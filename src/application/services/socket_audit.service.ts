import { randomUUID } from "node:crypto";

import type { Prisma } from "@prisma/client";

import { SocketAuditSpool } from "../../infrastructure/persistence/socket_audit_spool";
import { prismaClient } from "../../infrastructure/database/prisma/client";
import {
  MAINTENANCE_LOCK_IDS,
  runWithAdvisoryLock,
} from "../../infrastructure/database/advisory_lock";
import { socketEvents } from "../../shared/constants/socket_events";
import { commandAuditEvents } from "../../shared/constants/command_audit";
import { env } from "../../shared/config/env";
import { logger } from "../../shared/utils/logger";

const defaultRetentionDays = 90;
const defaultRetentionIntervalMs = 24 * 60 * 60 * 1000;
const defaultPruneBatchSize = env.socketAuditPruneBatchSize;

let retentionTimer: NodeJS.Timeout | null = null;
const auditProbeCooldownMs = 30_000;
let nextAuditProbeAt = 0;
let auditProbe: Promise<boolean> | undefined;
let auditTableState: "unknown" | "available" | "missing" = "unknown";
const pendingAuditOperations = new Set<Promise<unknown>>();

const auditMetrics = {
  spoolErrors: 0,
  writesAttempted: 0,
  writesSucceeded: 0,
  writesFailed: 0,
  writesSkippedTableMissing: 0,
  writesSampleSkipped: 0,
  writesDroppedOverflow: 0,
  pruneRuns: 0,
  pruneDeleted: 0,
  pruneFailed: 0,
};

const toErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Event types subject to `SOCKET_AUDIT_HIGH_VOLUME_SAMPLE_PERCENT` (default 100% outside production). */
const HIGH_VOLUME_SOCKET_AUDIT_EVENT_TYPES: ReadonlySet<string> = new Set([
  socketEvents.relayRpcChunk,
  socketEvents.relayRpcRequest,
  socketEvents.relayRpcResponse,
]);

const shouldSampleSkipHighVolumeAudit = (input: SocketAuditEventInput): boolean => {
  const pct = env.socketAuditHighVolumeSamplePercent;
  if (pct >= 100) {
    return false;
  }
  if (!HIGH_VOLUME_SOCKET_AUDIT_EVENT_TYPES.has(input.eventType)) {
    return false;
  }
  return Math.random() * 100 >= pct;
};

const isAuditTableMissing = (error: unknown): boolean => {
  const message = toErrorMessage(error).toLowerCase();
  return message.includes("audit_events") && message.includes("does not exist");
};

const trackPendingAuditOperation = async <T>(operation: Promise<T>): Promise<T> => {
  pendingAuditOperations.add(operation);
  try {
    return await operation;
  } finally {
    pendingAuditOperations.delete(operation);
  }
};

const markAuditTableMissing = (): void => {
  if (auditTableState !== "missing") {
    logger.warn("socket_audit_table_missing", { message: "audit_events table not found" });
  }
  auditTableState = "missing";
  nextAuditProbeAt = performance.now() + auditProbeCooldownMs;
};

const probeAuditTable = async (): Promise<boolean> => {
  try {
    const rows = await prismaClient.$queryRaw<Array<{ exists: boolean }>>`
      SELECT to_regclass('public.audit_events') IS NOT NULL AS "exists"
    `;
    if (rows[0]?.exists !== true) {
      markAuditTableMissing();
      return false;
    }
    auditTableState = "available";
    return true;
  } catch {
    nextAuditProbeAt = performance.now() + auditProbeCooldownMs;
    logger.warn("socket_audit_table_probe_failed", { retryAfterMs: auditProbeCooldownMs });
    return false;
  }
};

const canUseAuditTable = (): Promise<boolean> | boolean => {
  if (auditTableState === "available") return true;
  if (performance.now() < nextAuditProbeAt) return false;
  // Only test availability on demand. Never retain failed events for replay.
  auditProbe ??= probeAuditTable().finally(() => {
    auditProbe = undefined;
  });
  return auditProbe;
};

export interface SocketAuditEventInput {
  readonly eventType: string;
  readonly actorSocketId?: string;
  readonly actorUserId?: string | null;
  readonly actorRole?: string;
  readonly direction?: "consumer_to_agent" | "agent_to_consumer" | "control";
  readonly conversationId?: string;
  readonly agentId?: string;
  readonly requestId?: string;
  readonly streamId?: string;
  readonly traceId?: string;
  readonly payload?: unknown;
}

const spool = env.socketAuditSpoolDir
  ? new SocketAuditSpool({
      directory: env.socketAuditSpoolDir,
      immediate: env.socketAuditSpoolImmediate,
      instance: env.hubInstanceId.trim(),
      maxFiles: env.socketAuditSpoolMaxFiles,
      maxBytes: env.socketAuditSpoolMaxBytes,
      maxQueue: env.socketAuditMaxQueue,
      batchSize: env.socketAuditBatchMax,
      intervalMs: env.socketAuditBatchFlushMs,
      overflow: (count) => {
        auditMetrics.writesDroppedOverflow += count;
      },
      diskError: () => {
        auditMetrics.spoolErrors++;
        logger.warn("socket_audit_spool_failed");
      },
      deliver: async (rows) => {
        if (!(await canUseAuditTable())) return false;
        try {
          await trackPendingAuditOperation(
            prismaClient.auditEvent.createMany({
              data: rows.map((row) => ({
                id: row.id,
                eventType: row.eventType,
                createdAt: row.createdAt,
                direction: row.direction ?? null,
                actorRole: row.actorRole ?? null,
                actorUserId: row.actorUserId ?? null,
                conversationId: row.conversationId ?? null,
                agentId: row.agentId ?? null,
                requestId: row.requestId ?? null,
                streamId: row.streamId ?? null,
                traceId: row.traceId ?? null,
              })),
              skipDuplicates: true,
            }),
          );
          auditMetrics.writesSucceeded += rows.length;
          return true;
        } catch (error) {
          if (isAuditTableMissing(error)) markAuditTableMissing();
          else logger.warn("socket_audit_spool_write_failed");
          auditMetrics.writesFailed += rows.length;
          return false;
        }
      },
    })
  : undefined;

const auditEventQueue: SocketAuditEventInput[] = [];
// Memory-only tests have no audit backend. Explicit spool tests exercise delivery.
const isolatedTest = (): boolean =>
  env.nodeEnv === "test" && env.persistenceMode === "memory" && !spool;
let auditEventQueueHead = 0;
let auditBatchDebounceTimer: NodeJS.Timeout | null = null;
/** Chains flush work so concurrent producers do not drop batches. */
let auditFlushChain: Promise<void> = Promise.resolve();

const getAuditEventQueueLength = (): number =>
  Math.max(0, auditEventQueue.length - auditEventQueueHead);

const compactAuditEventQueue = (): void => {
  if (auditEventQueueHead === 0) {
    return;
  }
  if (auditEventQueueHead >= auditEventQueue.length) {
    auditEventQueue.length = 0;
    auditEventQueueHead = 0;
    return;
  }
  if (auditEventQueueHead >= 64 && auditEventQueueHead * 2 >= auditEventQueue.length) {
    auditEventQueue.splice(0, auditEventQueueHead);
    auditEventQueueHead = 0;
  }
};

const dequeueAuditBatch = (maxItems: number): SocketAuditEventInput[] => {
  const available = getAuditEventQueueLength();
  if (available <= 0) {
    return [];
  }
  const safeMaxItems = Math.max(1, Math.floor(maxItems));
  const end = Math.min(auditEventQueue.length, auditEventQueueHead + safeMaxItems);
  const batch = auditEventQueue.slice(auditEventQueueHead, end);
  auditEventQueueHead = end;
  compactAuditEventQueue();
  return batch;
};

const insertAuditEventRow = async (
  client: Pick<Prisma.TransactionClient, "$executeRaw">,
  input: SocketAuditEventInput,
): Promise<void> => {
  await client.$executeRaw`
    INSERT INTO audit_events (
      id,
      event_type,
      actor_socket_id,
      actor_user_id,
      actor_role,
      direction,
      conversation_id,
      agent_id,
      request_id,
      stream_id,
      trace_id,
      payload_json
    ) VALUES (
      ${randomUUID()},
      ${input.eventType},
      ${input.actorSocketId ?? null},
      ${input.actorUserId ?? null},
      ${input.actorRole ?? null},
      ${input.direction ?? null},
      ${input.conversationId ?? null},
      ${input.agentId ?? null},
      ${input.requestId ?? null},
      ${input.streamId ?? null},
      ${input.traceId ?? null},
      ${JSON.stringify(input.payload ?? null)}::jsonb
    )
  `;
};

const directEvents = new Set(commandAuditEvents);

// Bind a single JSON parameter for direct commands. This keeps Prisma from building
// hundreds of individual bindings on the event loop at each batch boundary.
const insertAuditBatch = async (batch: SocketAuditEventInput[]): Promise<void> => {
  const data = batch.map((row) => ({
    id: randomUUID(),
    eventType: row.eventType,
    actorSocketId: row.actorSocketId ?? null,
    actorUserId: row.actorUserId ?? null,
    actorRole: row.actorRole ?? null,
    direction: row.direction ?? null,
    conversationId: row.conversationId ?? null,
    agentId: row.agentId ?? null,
    requestId: row.requestId ?? null,
    streamId: row.streamId ?? null,
    traceId: row.traceId ?? null,
    payloadJson: (row.payload ?? null) as Prisma.InputJsonValue,
  }));
  if (!batch.every((row) => directEvents.has(row.eventType))) {
    await prismaClient.auditEvent.createMany({ data });
    return;
  }
  await prismaClient.$executeRaw`
    INSERT INTO audit_events (id, event_type, actor_user_id, actor_role, direction,
                              agent_id, request_id, trace_id, payload_json)
    SELECT id, "eventType", "actorUserId", "actorRole", direction,
           "agentId", "requestId", "traceId", "payloadJson"
    FROM jsonb_to_recordset(${JSON.stringify(data)}::jsonb)
      AS events(id text, "eventType" text, "actorUserId" text, "actorRole" text,
                direction text, "agentId" text, "requestId" text, "traceId" text, "payloadJson" jsonb)
  `;
};

const performAuditFlush = async (): Promise<void> => {
  if (auditBatchDebounceTimer) {
    clearTimeout(auditBatchDebounceTimer);
    auditBatchDebounceTimer = null;
  }

  while (getAuditEventQueueLength() > 0) {
    if (!(await canUseAuditTable())) {
      const dropped = getAuditEventQueueLength();
      auditMetrics.writesSkippedTableMissing += dropped;
      auditEventQueue.length = 0;
      auditEventQueueHead = 0;
      return;
    }

    const batch = dequeueAuditBatch(env.socketAuditBatchMax);
    await trackPendingAuditOperation(
      (async () => {
        try {
          await insertAuditBatch(batch);
          auditMetrics.writesSucceeded += batch.length;
        } catch (error: unknown) {
          if (isAuditTableMissing(error)) {
            markAuditTableMissing();
            auditMetrics.writesSkippedTableMissing += batch.length;

            return;
          }

          auditMetrics.writesFailed += batch.length;
          logger.warn("socket_audit_write_failed", { message: toErrorMessage(error) });
        }
      })(),
    );
  }
};

const queueAuditFlush = (): void => {
  auditFlushChain = auditFlushChain
    .then(() => performAuditFlush())
    .catch((error: unknown) => {
      logger.warn("socket_audit_flush_chain_failed", { message: toErrorMessage(error) });
    });
};

const scheduleDebouncedAuditFlush = (): void => {
  if (auditBatchDebounceTimer) {
    return;
  }
  auditBatchDebounceTimer = setTimeout(() => {
    auditBatchDebounceTimer = null;
    queueAuditFlush();
  }, env.socketAuditBatchFlushMs);
  auditBatchDebounceTimer.unref?.();
};

/** Await during shutdown so queued batched events hit the database. */
export const flushPendingSocketAuditEvents = async (): Promise<void> => {
  if (spool) return spool.flush();
  if (env.socketAuditBatchMax <= 1) {
    return;
  }
  if (auditBatchDebounceTimer) {
    clearTimeout(auditBatchDebounceTimer);
    auditBatchDebounceTimer = null;
  }
  queueAuditFlush();
  await auditFlushChain;
};

const acceptAuditEvent = (input: SocketAuditEventInput): boolean => {
  if (isolatedTest()) return false;
  auditMetrics.writesAttempted += 1;

  if (shouldSampleSkipHighVolumeAudit(input)) {
    auditMetrics.writesSampleSkipped += 1;
    return false;
  }
  return true;
};

// Only group inputs already owned by the caller. Never wait for another RPC.
export const recordSocketAuditEvents = async (
  inputs: readonly SocketAuditEventInput[],
): Promise<void> => {
  if (!spool || !env.socketAuditSpoolImmediate) {
    for (const input of inputs) await recordSocketAuditEvent(input);
    return;
  }
  const accepted: SocketAuditEventInput[] = [];
  const limit = Math.min(env.socketAuditBatchMax, env.socketAuditMaxQueue, 96);
  for (const input of inputs) {
    if (acceptAuditEvent(input)) accepted.push(input);
    if (accepted.length === limit) {
      spool.enqueueMany(accepted);
      accepted.length = 0;
    }
  }
  if (accepted.length) spool.enqueueMany(accepted);
};

export const recordSocketAuditEvent = async (input: SocketAuditEventInput): Promise<void> => {
  if (!acceptAuditEvent(input)) return;

  if (spool) {
    spool.enqueue(input);
    return;
  }
  if (env.socketAuditBatchMax <= 1) {
    if (!(await canUseAuditTable())) {
      auditMetrics.writesSkippedTableMissing += 1;
      return;
    }

    await trackPendingAuditOperation(
      (async () => {
        try {
          await insertAuditEventRow(prismaClient, input);
          auditMetrics.writesSucceeded += 1;
        } catch (error: unknown) {
          if (isAuditTableMissing(error)) {
            markAuditTableMissing();
            auditMetrics.writesSkippedTableMissing += 1;

            return;
          }

          auditMetrics.writesFailed += 1;
          logger.warn("socket_audit_write_failed", { message: toErrorMessage(error) });
        }
      })(),
    );
    return;
  }

  // Bounded queue: when the cap is hit, drop the OLDEST event (FIFO). This is
  // preferable to dropping the new event because the older one was already
  // overdue if we are this far behind.
  const cap = env.socketAuditMaxQueue;
  if (cap > 0 && getAuditEventQueueLength() >= cap) {
    auditEventQueueHead = Math.min(auditEventQueue.length, auditEventQueueHead + 1);
    compactAuditEventQueue();
    auditMetrics.writesDroppedOverflow += 1;
  }
  auditEventQueue.push(input);
  if (getAuditEventQueueLength() >= env.socketAuditBatchMax) {
    queueAuditFlush();
  } else {
    scheduleDebouncedAuditFlush();
  }
};

const toNumber = (value: unknown): number => {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "bigint") {
    return Number(value);
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
};

export const pruneSocketAuditOlderThanDays = async (
  retentionDays = defaultRetentionDays,
  options?: { readonly batchSize?: number },
): Promise<number> => {
  if (isolatedTest()) return 0;
  auditMetrics.pruneRuns += 1;

  if (!(await canUseAuditTable())) {
    return 0;
  }

  const safeDays = Number.isFinite(retentionDays)
    ? Math.max(1, Math.floor(retentionDays))
    : defaultRetentionDays;
  const safeBatchSize = Number.isFinite(options?.batchSize)
    ? Math.max(100, Math.floor(options?.batchSize ?? defaultPruneBatchSize))
    : defaultPruneBatchSize;
  const cutoff = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);

  return trackPendingAuditOperation(
    (async () => {
      try {
        let totalDeleted = 0;

        while (true) {
          const rows = await prismaClient.$queryRaw<Array<{ deleted: number | bigint }>>`
            WITH candidate AS (
              SELECT id
              FROM audit_events
              WHERE created_at < ${cutoff}
              ORDER BY created_at ASC
              LIMIT ${safeBatchSize}
            ),
            deleted AS (
              DELETE FROM audit_events target
              USING candidate
              WHERE target.id = candidate.id
              RETURNING target.id
            )
            SELECT COUNT(*)::int AS deleted FROM deleted
          `;

          const deletedInBatch = toNumber(rows[0]?.deleted ?? 0);
          totalDeleted += deletedInBatch;
          if (deletedInBatch < safeBatchSize) {
            break;
          }
        }

        auditMetrics.pruneDeleted += totalDeleted;

        if (totalDeleted > 0) {
          logger.info("socket_audit_pruned", {
            deleted: totalDeleted,
            retentionDays: safeDays,
            batchSize: safeBatchSize,
          });
        }

        return totalDeleted;
      } catch (error: unknown) {
        if (isAuditTableMissing(error)) {
          markAuditTableMissing();
        } else {
          logger.warn("socket_audit_prune_failed", { message: toErrorMessage(error) });
        }

        auditMetrics.pruneFailed += 1;
        return 0;
      }
    })(),
  );
};

export const startSocketAuditRetentionScheduler = (options?: {
  readonly retentionDays?: number;
  readonly intervalMs?: number;
  readonly batchSize?: number;
}): void => {
  spool?.start();
  if (isolatedTest()) return;
  if (retentionTimer) {
    return;
  }

  const retentionDays = options?.retentionDays ?? defaultRetentionDays;
  const intervalMs = options?.intervalMs ?? defaultRetentionIntervalMs;
  const batchSize = options?.batchSize ?? defaultPruneBatchSize;

  // Each replica runs the same scheduler; the advisory lock ensures only one
  // instance actually issues the DELETE batches. Others log at debug and skip.
  const run = (): void => {
    void runWithAdvisoryLock(MAINTENANCE_LOCK_IDS.socketAuditPrune, "socket_audit_prune", () =>
      pruneSocketAuditOlderThanDays(retentionDays, { batchSize }),
    );
  };

  run();
  retentionTimer = setInterval(run, intervalMs);
  retentionTimer.unref?.();
};

export const stopSocketAuditRetentionScheduler = (): void => {
  spool?.stop();
  if (!retentionTimer) {
    return;
  }
  clearInterval(retentionTimer);
  retentionTimer = null;
};

export const waitForSocketAuditDrain = async (
  timeoutMs = 2_000,
): Promise<{ readonly drained: boolean; readonly pending: number }> => {
  const safeTimeoutMs = Number.isFinite(timeoutMs) ? Math.max(50, Math.floor(timeoutMs)) : 2_000;
  const deadlineMs = Date.now() + safeTimeoutMs;

  const pending = (): number =>
    pendingAuditOperations.size + (spool?.queued ?? getAuditEventQueueLength());
  while (pending() > 0 && Date.now() < deadlineMs) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  return {
    drained: pending() === 0,
    pending: pending(),
  };
};

export const getSocketAuditMetricsSnapshot = (): {
  readonly spoolEnabled: boolean;
  readonly spoolBytes: number;
  readonly spoolMaxBytes: number;
  readonly spoolMaxFiles: number;
  readonly spoolMaxQueue: number;
  readonly spoolOldestSeconds: number;
  readonly spoolFiles: number;
  readonly spoolErrors: number;
  readonly spoolQuarantined: number;
  readonly writesAttempted: number;
  readonly writesSucceeded: number;
  readonly writesFailed: number;
  readonly writesSkippedTableMissing: number;
  readonly writesSampleSkipped: number;
  readonly writesDroppedOverflow: number;
  readonly pruneRuns: number;
  readonly pruneDeleted: number;
  readonly pruneFailed: number;
  readonly pendingOperations: number;
  readonly queuedEvents: number;
} => ({
  spoolEnabled: spool !== undefined,
  spoolBytes: spool?.bytes ?? 0,
  spoolMaxBytes: env.socketAuditSpoolMaxBytes,
  spoolMaxFiles: env.socketAuditSpoolMaxFiles,
  spoolMaxQueue: env.socketAuditMaxQueue,
  spoolOldestSeconds: spool?.oldestSeconds ?? 0,
  spoolFiles: spool?.pendingFiles ?? 0,
  spoolErrors: auditMetrics.spoolErrors,
  spoolQuarantined: spool?.quarantined ?? 0,
  writesAttempted: auditMetrics.writesAttempted,
  writesSucceeded: auditMetrics.writesSucceeded,
  writesFailed: auditMetrics.writesFailed,
  writesSkippedTableMissing: auditMetrics.writesSkippedTableMissing,
  writesSampleSkipped: auditMetrics.writesSampleSkipped,
  writesDroppedOverflow: auditMetrics.writesDroppedOverflow,
  pruneRuns: auditMetrics.pruneRuns,
  pruneDeleted: auditMetrics.pruneDeleted,
  pruneFailed: auditMetrics.pruneFailed,
  pendingOperations: pendingAuditOperations.size,
  queuedEvents: spool?.queued ?? getAuditEventQueueLength(),
});
