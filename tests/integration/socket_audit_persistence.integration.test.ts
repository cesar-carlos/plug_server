import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { prismaClient } from "../../src/infrastructure/database/prisma/client";
import {
  recordSocketAuditEvent,
  flushPendingSocketAuditEvents,
} from "../../src/application/services/socket_audit.service";
import { env } from "../../src/shared/config/env";
import { auditCommand } from "../../src/application/agent_commands/command_audit";
import { socketEvents } from "../../src/shared/constants/socket_events";
import {
  assertInfrastructureOrSkip,
  probeDatabaseInfrastructure,
  integrationHookTimeoutMs,
  type InfrastructureProbeResult,
} from "./helpers/integration_infrastructure";

describe("socket audit persistence", () => {
  let probe: InfrastructureProbeResult = { ok: false, reason: "probe not started" };
  beforeAll(async () => {
    probe = (await probeDatabaseInfrastructure()).probe;
  }, integrationHookTimeoutMs);

  it("should persist both direct channels with nullable IDs and only allowlisted metadata", async (ctx) => {
    assertInfrastructureOrSkip(ctx, probe);
    const traceId = randomUUID();
    const sub = randomUUID();
    const agentId = randomUUID();
    const id = randomUUID();
    const previous = env.persistenceMode;
    Object.assign(env, { persistenceMode: "prisma" });
    try {
      const actor = { sub, principal_type: "client" };
      auditCommand(
        {
          channel: "rest:command",
          actor,
          agentId,
          traceId,
          command: { id, method: "sql.execute", params: { sql: "secret" } },
        },
        {
          result: {
            requestId: id,
            response: {
              type: "single",
              item: { success: false, error: { code: -32000, message: "secret" } },
            },
          },
        },
      );
      auditCommand(
        {
          channel: "agents:command",
          actor,
          agentId: "secret",
          command: { id: "secret", method: "secret" },
        },
        { outcome: "invalid" },
      );
      await flushPendingSocketAuditEvents();
      const rows = await prismaClient.auditEvent.findMany({
        where: { actorUserId: sub },
        orderBy: { eventType: "asc" },
      });
      expect(rows).toMatchObject([
        {
          eventType: "agents:command.invalid",
          agentId: null,
          requestId: null,
          traceId: null,
          payloadJson: {},
        },
        {
          eventType: "rest:command.rpc_error",
          actorRole: "client",
          direction: "control",
          agentId,
          requestId: id,
          traceId,
          payloadJson: { method: "sql.execute", rpcCode: -32000 },
        },
      ]);
      expect(new Set(rows.map((row) => row.id)).size).toBe(2);
      expect(JSON.stringify(rows)).not.toContain("secret");
    } finally {
      Object.assign(env, { persistenceMode: previous });
      await prismaClient.auditEvent.deleteMany({ where: { actorUserId: sub } });
    }
  });

  it("persists correlated relay response, chunk and complete audit records in PostgreSQL", async (ctx) => {
    assertInfrastructureOrSkip(ctx, probe);
    const requestId = randomUUID();
    const samplePercent = env.socketAuditHighVolumeSamplePercent;
    const persistenceMode = env.persistenceMode;
    Object.assign(env, { socketAuditHighVolumeSamplePercent: 100, persistenceMode: "prisma" });
    try {
      for (const eventType of [
        socketEvents.relayRpcResponse,
        socketEvents.relayRpcChunk,
        socketEvents.relayRpcComplete,
      ]) {
        await recordSocketAuditEvent({
          eventType,
          requestId,
          actorSocketId: "isolated-audit-test",
          direction: "agent_to_consumer",
          payload: { request_id: requestId },
        });
      }
      await flushPendingSocketAuditEvents();
      const rows = await prismaClient.$queryRaw<
        Array<{ event_type: string; payload_json: { request_id: string } }>
      >`SELECT event_type, payload_json FROM audit_events WHERE request_id = ${requestId}`;
      expect(rows.map((row) => row.event_type).sort()).toEqual(
        [
          socketEvents.relayRpcResponse,
          socketEvents.relayRpcChunk,
          socketEvents.relayRpcComplete,
        ].sort(),
      );
      expect(rows.every((row) => row.payload_json.request_id === requestId)).toBe(true);
    } finally {
      Object.assign(env, { socketAuditHighVolumeSamplePercent: samplePercent, persistenceMode });
      await prismaClient.$executeRaw`DELETE FROM audit_events WHERE request_id = ${requestId}`;
    }
  });
});
