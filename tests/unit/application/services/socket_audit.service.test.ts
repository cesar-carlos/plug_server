import { afterEach, describe, expect, it, vi } from "vitest";

import { socketEvents } from "../../../../src/shared/constants/socket_events";

describe("socket_audit.service", () => {
  it("should never probe PostgreSQL for memory-only tests, even on prune", async () => {
    const query = vi.fn().mockResolvedValue([{ exists: false }]);
    vi.doMock("../../../../src/shared/config/env", () => ({
      env: { nodeEnv: "test", persistenceMode: "memory", socketAuditBatchMax: 1 },
    }));
    vi.doMock("../../../../src/infrastructure/database/prisma/client", () => ({
      prismaClient: { $queryRaw: query },
    }));
    const audit = await import("../../../../src/application/services/socket_audit.service");
    await audit.recordSocketAuditEvent({ eventType: socketEvents.relayConversationStart });
    await audit.flushPendingSocketAuditEvents();
    await audit.pruneSocketAuditOlderThanDays();
    expect(query).not.toHaveBeenCalled();
    expect(audit.getSocketAuditMetricsSnapshot().writesAttempted).toBe(0);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it.each(["missing", "transient", "write", "batch", "prune"])(
    "should share one audit probe after 30 seconds and never replay dropped events (%s)",
    async (failure) => {
      vi.useFakeTimers();
      const query = vi.fn().mockResolvedValue([{ exists: true }]);
      const write = vi.fn().mockResolvedValue(undefined);
      const batch = vi.fn().mockResolvedValue({ count: 1 });
      const absent = new Error('relation "audit_events" does not exist');
      if (failure === "missing") query.mockResolvedValueOnce([{ exists: false }]);
      if (failure === "transient") query.mockRejectedValueOnce(new Error("offline"));
      if (failure === "write") write.mockRejectedValueOnce(absent);
      if (failure === "batch") batch.mockRejectedValueOnce(absent);
      if (failure === "prune")
        query.mockResolvedValueOnce([{ exists: true }]).mockRejectedValueOnce(absent);
      vi.doMock("../../../../src/shared/config/env", () => ({
        env: {
          socketAuditBatchMax: failure === "batch" ? 10 : 1,
          socketAuditBatchFlushMs: 150,
          socketAuditPruneBatchSize: 5000,
        },
      }));
      vi.doMock("../../../../src/infrastructure/database/prisma/client", () => ({
        prismaClient: { $queryRaw: query, $executeRaw: write, auditEvent: { createMany: batch } },
      }));
      vi.doMock("../../../../src/shared/utils/logger", () => ({
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      }));
      const audit = await import("../../../../src/application/services/socket_audit.service");
      const record = (eventType: string): Promise<void> =>
        audit.recordSocketAuditEvent({ eventType });
      if (failure === "prune") await audit.pruneSocketAuditOlderThanDays();
      else await record("before");
      await audit.flushPendingSocketAuditEvents();
      const initial = failure === "prune" ? 2 : 1;
      await vi.advanceTimersByTimeAsync(29_999);
      await record("during");
      await audit.flushPendingSocketAuditEvents();
      expect(query).toHaveBeenCalledTimes(initial);
      await vi.advanceTimersByTimeAsync(1);
      expect(query).toHaveBeenCalledTimes(initial);
      await Promise.all([record("after"), record("concurrent")]);
      await audit.flushPendingSocketAuditEvents();
      expect(query).toHaveBeenCalledTimes(initial + 1);
      expect(audit.getSocketAuditMetricsSnapshot()).toMatchObject({
        writesSucceeded: 2,
        writesSkippedTableMissing: failure === "prune" ? 1 : 2,
      });
      if (failure === "batch") {
        expect(
          batch.mock.calls.at(-1)?.[0].data.map((row: { eventType: string }) => row.eventType),
        ).toEqual(["after", "concurrent"]);
      }
    },
  );

  it("should ignore missing audit table errors when recording audit events", async () => {
    vi.resetModules();
    const warn = vi.fn();

    vi.doMock("../../../../src/shared/config/env", () => ({
      env: {
        socketAuditBatchMax: 1,
        socketAuditBatchFlushMs: 150,
        socketAuditPruneBatchSize: 5000,
      },
    }));
    vi.doMock("../../../../src/infrastructure/database/prisma/client", () => ({
      prismaClient: {
        $queryRaw: vi.fn().mockResolvedValue([{ exists: true }]),
        $executeRaw: vi.fn().mockRejectedValue(new Error('relation "audit_events" does not exist')),
      },
    }));
    vi.doMock("../../../../src/shared/utils/logger", () => ({
      logger: { info: vi.fn(), warn, error: vi.fn() },
    }));

    const { recordSocketAuditEvent } =
      await import("../../../../src/application/services/socket_audit.service");

    await expect(
      recordSocketAuditEvent({
        eventType: "relay:conversation.start",
        actorSocketId: "socket-1",
      }),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("should prune audit events older than the configured retention", async () => {
    vi.resetModules();

    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ exists: true }])
      .mockResolvedValueOnce([{ deleted: 3 }]);

    vi.doMock("../../../../src/infrastructure/database/prisma/client", () => ({
      prismaClient: {
        $queryRaw: queryRaw,
        $executeRaw: vi.fn(),
      },
    }));
    vi.doMock("../../../../src/shared/utils/logger", () => ({
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    }));

    const { pruneSocketAuditOlderThanDays } =
      await import("../../../../src/application/services/socket_audit.service");

    await expect(pruneSocketAuditOlderThanDays(90)).resolves.toBe(3);
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it("should sample-skip high-volume relay unary audit events when percent is below 100", async () => {
    vi.resetModules();
    vi.spyOn(Math, "random").mockReturnValue(0.99);

    vi.doMock("../../../../src/shared/config/env", () => ({
      env: {
        socketAuditBatchMax: 1,
        socketAuditBatchFlushMs: 150,
        socketAuditMaxQueue: 0,
        socketAuditHighVolumeSamplePercent: 50,
        socketAuditPruneBatchSize: 5000,
      },
    }));
    vi.doMock("../../../../src/infrastructure/database/prisma/client", () => ({
      prismaClient: {
        $queryRaw: vi.fn().mockResolvedValue([{ exists: true }]),
        $executeRaw: vi.fn().mockResolvedValue(undefined),
      },
    }));
    vi.doMock("../../../../src/shared/utils/logger", () => ({
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    }));

    const { recordSocketAuditEvent, getSocketAuditMetricsSnapshot } =
      await import("../../../../src/application/services/socket_audit.service");

    await recordSocketAuditEvent({
      eventType: socketEvents.relayRpcRequest,
      actorSocketId: "socket-1",
    });
    await recordSocketAuditEvent({
      eventType: socketEvents.relayRpcResponse,
      actorSocketId: "socket-2",
    });
    await recordSocketAuditEvent({
      eventType: socketEvents.relayRpcChunk,
      actorSocketId: "socket-3",
    });

    const metrics = getSocketAuditMetricsSnapshot();
    expect(metrics.writesAttempted).toBe(3);
    expect(metrics.writesSampleSkipped).toBe(3);
    expect(metrics.writesSucceeded).toBe(0);
  });

  it("should still persist low-volume audit events when high-volume sample percent is below 100", async () => {
    vi.resetModules();

    const executeRaw = vi.fn().mockResolvedValue(undefined);
    vi.doMock("../../../../src/shared/config/env", () => ({
      env: {
        socketAuditBatchMax: 1,
        socketAuditBatchFlushMs: 150,
        socketAuditMaxQueue: 0,
        socketAuditHighVolumeSamplePercent: 25,
        socketAuditPruneBatchSize: 5000,
      },
    }));
    vi.doMock("../../../../src/infrastructure/database/prisma/client", () => ({
      prismaClient: {
        $queryRaw: vi.fn().mockResolvedValue([{ exists: true }]),
        $executeRaw: executeRaw,
      },
    }));
    vi.doMock("../../../../src/shared/utils/logger", () => ({
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    }));

    const { recordSocketAuditEvent, getSocketAuditMetricsSnapshot } =
      await import("../../../../src/application/services/socket_audit.service");

    await recordSocketAuditEvent({
      eventType: socketEvents.relayConversationStart,
      actorSocketId: "socket-1",
    });

    const metrics = getSocketAuditMetricsSnapshot();
    expect(metrics.writesAttempted).toBe(1);
    expect(metrics.writesSampleSkipped).toBe(0);
    expect(metrics.writesSucceeded).toBe(1);
    expect(executeRaw).toHaveBeenCalledTimes(1);
  });
});
