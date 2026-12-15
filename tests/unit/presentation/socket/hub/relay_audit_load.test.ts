import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as Config from "../../../../../src/shared/config/env";
import { expect, it, vi } from "vitest";
import { socketEvents } from "../../../../../src/shared/constants/socket_events";
import {
  decodePayloadFrame,
  encodePayloadFrame,
} from "../../../../../src/shared/utils/payload_frame";

it("should preserve relay delivery through a two-minute audit outage and bounded drain", async () => {
  const root = await mkdtemp(join(tmpdir(), "relay-audit-"));
  const saved = new Set<string>();
  let offline = false;
  const write = vi.fn(
    async ({
      data,
      skipDuplicates,
    }: {
      data: { id: string; requestId: string }[];
      skipDuplicates: boolean;
    }) => {
      if (offline) throw new Error("offline");
      expect(skipDuplicates).toBe(true);
      for (const row of data) saved.add(row.requestId);
      return { count: data.length };
    },
  );
  vi.doMock("../../../../../src/shared/config/env", async (importOriginal) => {
    const { env } = await importOriginal<typeof Config>();
    return {
      env: {
        ...env,
        socketAuditSpoolDir: root,
        hubInstanceId: "load",
        socketAuditSpoolMaxFiles: 512,
        socketAuditSpoolMaxBytes: 67108864,
        socketAuditMaxQueue: 8,
        socketAuditBatchMax: 48,
        socketAuditBatchFlushMs: 200,
        socketAuditHighVolumeSamplePercent: 100,
      },
    };
  });
  vi.doMock("../../../../../src/infrastructure/database/prisma/client", () => ({
    prismaClient: { $queryRaw: async () => [{ exists: true }], auditEvent: { createMany: write } },
  }));
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
  try {
    const { flushPendingSocketAuditEvents: flush, getSocketAuditMetricsSnapshot: metrics } =
      await import("../../../../../src/application/services/socket_audit.service");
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
    for (let cycle = 0; cycle < 100; cycle++) {
      await traffic(4, 4, baseline);
      await flush();
      vi.advanceTimersByTime(200);
    }
    expect(saved.size).toBe(400);
    offline = true;
    const thresholds: number[] = [];
    for (let cycle = 1; cycle <= 600; cycle++) {
      await traffic(4, cycle <= 512 ? 4 : 0, outage);
      await flush();
      const m = metrics();
      expect(m.spoolFiles).toBe(Math.min(512, cycle));
      expect(m.writesDroppedOverflow).toBe(4 * Math.max(0, cycle - 512));
      expect(m.spoolBytes).toBeLessThanOrEqual(m.spoolMaxBytes);
      if (m.spoolFiles / m.spoolMaxFiles >= [0.7, 0.9, 1][thresholds.length]!)
        thresholds.push(cycle);
      if (cycle < 600) vi.advanceTimersByTime(200);
    }
    expect(thresholds).toEqual([359, 461, 512]);
    const peak = metrics();
    expect(peak.spoolOldestSeconds).toBe(119.8);
    expect(saved.size).toBe(400);
    expect(write).toHaveBeenCalledTimes(104);
    await traffic(10, 0, outage);
    expect(metrics()).toMatchObject({ queuedEvents: 8, writesDroppedOverflow: 354 });
    await flush();
    expect(metrics().writesDroppedOverflow).toBe(362);
    offline = false;
    vi.advanceTimersByTime(200);
    const started = process.hrtime.bigint();
    const draining = flush();
    await vi.waitFor(() => expect(saved.size).toBeGreaterThan(400), { interval: 1 });
    await traffic(4, 4, drain);
    await draining;
    await flush();
    const drainMs = Number(process.hrtime.bigint() - started) / 1e6;
    expect(saved).toEqual(expected);
    expect(metrics()).toMatchObject({
      spoolFiles: 0,
      queuedEvents: 0,
      spoolBytes: 0,
      spoolErrors: 0,
      writesDroppedOverflow: 362,
      writesSucceeded: 2452,
      writesAttempted: calls,
    });
    expect(await readdir(join(root, (await readdir(root))[0]!))).toEqual([]);
    expect(emitToConsumer).toHaveBeenCalledTimes(calls);
    expect(dispatchAgentSocketEmit).toHaveBeenCalledTimes(calls);
    const p95 = (times: number[]): number =>
      times.sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1]!;
    expect(p95(outage)).toBeLessThan(100);
    process.stdout.write(
      JSON.stringify({
        scenario: "relay audit load",
        calls,
        baselineP95: p95(baseline),
        offlineP95: p95(outage),
        drainMs,
        peakBytes: peak.spoolBytes,
      }) + "\n",
    );
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
    await rm(root, { recursive: true, force: true });
  }
}, 60000);
