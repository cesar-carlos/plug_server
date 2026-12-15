import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, vi } from "vitest";
import { socketEvents } from "../../../../../src/shared/constants/socket_events";
import {
  decodePayloadFrame,
  encodePayloadFrame,
} from "../../../../../src/shared/utils/payload_frame";

it.runIf(["1", "951"].includes(process.env.RUN_AUDIT_PEAK ?? ""))(
  "should keep the relay responsive during forty minutes of bursty audit traffic",
  async () => {
    vi.resetModules();
    const root = await mkdtemp(join(tmpdir(), "relay-audit-"));
    const saved = new Set<string>();
    let offline = false;
    let attempts = 0;
    const write = async ({
      data,
      skipDuplicates,
    }: {
      data: { id: string; requestId: string }[];
      skipDuplicates: boolean;
    }): Promise<{ count: number }> => {
      if (offline) {
        attempts++;
        throw new Error("offline");
      }
      expect(skipDuplicates).toBe(true);
      for (const row of data) {
        if (saved.has(row.requestId)) throw new Error("duplicate");
        saved.add(row.requestId);
      }
      return { count: data.length };
    };
    const extreme = process.env.RUN_AUDIT_PEAK === "951";
    const limit = extreme ? 20000 : 10000;
    vi.stubEnv("SOCKET_AUDIT_SPOOL_DIR", root);
    vi.stubEnv("HUB_INSTANCE_ID", "load");
    vi.stubEnv("SOCKET_AUDIT_SPOOL_MAX_FILES", String(limit));
    vi.stubEnv("SOCKET_AUDIT_SPOOL_MAX_BYTES", "536870912");
    vi.stubEnv("SOCKET_AUDIT_MAX_QUEUE", "50000");
    vi.stubEnv("SOCKET_AUDIT_BATCH_MAX", "96");
    vi.stubEnv("SOCKET_AUDIT_BATCH_FLUSH_MS", "400");
    vi.stubEnv("SOCKET_AUDIT_HIGH_VOLUME_SAMPLE_PERCENT", "100");
    vi.doMock("../../../../../src/infrastructure/database/prisma/client", () => ({
      prismaClient: {
        $queryRaw: async () => [{ exists: true }],
        auditEvent: { createMany: write },
      },
    }));
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
    try {
      const {
        recordSocketAuditEvent,
        flushPendingSocketAuditEvents: flush,
        getSocketAuditMetricsSnapshot: metrics,
      } = await import("../../../../../src/application/services/socket_audit.service");
      const {
        registerAgentAndConversation,
        wireHandlers,
        CONSUMER_SOCKET_ID,
        CONVERSATION_ID,
        AGENT_SOCKET_ID,
      } = await import("./relay_fast_path.fixture");
      registerAgentAndConversation();
      const { dispatchHandlers, inboundHandlers, dispatchAgentSocketEmit, emitToConsumer } =
        wireHandlers();
      const expected = new Set<string>();
      let calls = 0;
      const traffic = async (count: number, retain: number, latencies: number[]): Promise<void> => {
        for (let i = 0; i < count; i++) {
          const id = "load-" + calls;
          const start = process.hrtime.bigint();
          const { requestId } = await dispatchHandlers.dispatchRelayRpcToAgent({
            conversationId: CONVERSATION_ID,
            consumerSocketId: CONSUMER_SOCKET_ID,
            rawFramePayload: encodePayloadFrame({
              jsonrpc: "2.0",
              method: "agent.getHealth",
              id,
              params: {},
            }),
            fastPath: true,
          });
          if (i < retain) expected.add(requestId);
          const sent = dispatchAgentSocketEmit.mock.calls[calls]!;
          const frame = decodePayloadFrame(sent[1]);
          expect(
            sent[0] === socketEvents.rpcRequest &&
              frame.ok &&
              frame.value.frame.requestId === requestId,
          ).toBe(true);
          inboundHandlers.handleAgentRpcResponse(
            AGENT_SOCKET_ID,
            encodePayloadFrame(
              { jsonrpc: "2.0", id: requestId, result: { status: "healthy" } },
              { requestId },
            ),
          );
          await new Promise<void>((resolve) => setImmediate(resolve));
          latencies.push(Number(process.hrtime.bigint() - start) / 1e6);
          const reply = emitToConsumer.mock.calls[calls++]!;
          const decoded = decodePayloadFrame(reply[2]);
          expect(
            reply[0] === CONSUMER_SOCKET_ID &&
              reply[1] === socketEvents.relayRpcResponse &&
              decoded.ok &&
              decoded.value.data,
          ).toMatchObject({ id, result: { status: "healthy" } });
        }
      };

      const baseline: number[] = [],
        outage: number[] = [],
        drain: number[] = [];
      await traffic(48, 48, baseline);
      await flush();
      expect(saved.size).toBe(48);
      offline = true;
      const start = process.hrtime.bigint();
      let synthetic = 0;
      for (let cycle = 1; cycle <= 6000; cycle++) {
        const n = extreme ? (cycle % 10 === 0 ? 951 : 1) : cycle % 5 === 0 ? 288 : 48;
        await traffic(1, 1, outage);
        for (let i = 1; i < n; i++) {
          const requestId = "00000000-0000-4000-8000-" + String(++synthetic).padStart(12, "0");
          await recordSocketAuditEvent({
            eventType: socketEvents.relayRpcResponse,
            requestId,
            direction: "agent_to_consumer",
          });
        }
        expect(metrics().queuedEvents).toBe(n);
        await flush();
        const m = metrics();
        expect(m.spoolFiles).toBe(
          cycle + (extreme ? 9 * Math.floor(cycle / 10) : 2 * Math.floor(cycle / 5)),
        );
        expect(m.spoolBytes).toBeLessThanOrEqual(m.spoolMaxBytes);
        expect(m.writesDroppedOverflow).toBe(0);
        if (cycle < 6000) vi.advanceTimersByTime(400);
      }
      const peak = metrics();
      expect(peak.spoolFiles).toBe(extreme ? 11400 : 8400);
      expect(peak.spoolMaxFiles).toBe(limit);
      expect(peak.spoolMaxQueue).toBe(50000);
      expect(peak.spoolMaxBytes).toBe(536870912);
      expect(peak.writesAttempted).toBe(576048);
      expect(attempts).toBe(80);
      expect(saved.size).toBe(48);
      offline = false;
      vi.advanceTimersByTime(400);
      const recovery = process.hrtime.bigint();
      let done = false;
      const draining = flush().then(() => {
        done = true;
      });
      while (!done) {
        await traffic(1, 1, drain);
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
      }
      await draining;
      await flush();
      const finish = process.hrtime.bigint();
      expect(drain.length).toBeGreaterThan(1);
      expect(saved.size).toBe(synthetic + calls);
      for (const id of expected) if (!saved.has(id)) throw new Error("missing RPC audit");
      expect(metrics()).toMatchObject({
        spoolFiles: 0,
        queuedEvents: 0,
        spoolBytes: 0,
        spoolErrors: 0,
        writesDroppedOverflow: 0,
        writesSucceeded: saved.size,
        writesAttempted: saved.size,
      });
      expect(await readdir(join(root, (await readdir(root))[0]!))).toEqual([]);
      expect(emitToConsumer).toHaveBeenCalledTimes(calls);
      expect(dispatchAgentSocketEmit).toHaveBeenCalledTimes(calls);
      const p95 = (times: number[]): number =>
        times.sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1]!;
      expect(p95(outage)).toBeLessThan(100);
      expect(p95(drain)).toBeLessThan(100);
      process.stdout.write(
        JSON.stringify({
          calls,
          baseline: p95(baseline),
          offline: p95(outage),
          drain: p95(drain),
          duringDrain: drain.length,
          peakBytes: peak.spoolBytes,
          outageMs: Number(recovery - start) / 1e6,
          drainMs: Number(finish - recovery) / 1e6,
          saved: saved.size,
        }) + "\n",
      );
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
  300000,
);
