import { readFileSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as AuditService from "../../../../src/application/services/socket_audit.service";

let root: string;
const probe = vi.fn();
const write = vi.fn();
const load = async (
  instance = "one",
  folder = root,
  files = 1,
  bytes = 1048576,
  immediate = false,
  maxQueue = 2,
): Promise<typeof AuditService> => {
  vi.resetModules();
  vi.doMock("../../../../src/shared/config/env", () => ({
    env: {
      socketAuditSpoolDir: folder,
      socketAuditSpoolImmediate: immediate,
      hubInstanceId: instance,
      socketAuditSpoolMaxFiles: files,
      socketAuditSpoolMaxBytes: bytes,
      socketAuditMaxQueue: maxQueue,
      socketAuditBatchMax: 2,
      socketAuditBatchFlushMs: 100,
      socketAuditPruneBatchSize: 5000,
      socketAuditHighVolumeSamplePercent: 100,
    },
  }));
  vi.doMock("../../../../src/infrastructure/database/prisma/client", () => ({
    prismaClient: { $queryRaw: probe, auditEvent: { createMany: write } },
  }));
  return import("../../../../src/application/services/socket_audit.service");
};
const event = {
  eventType: "relay:rpc.request",
  requestId: "secret",
  payload: { sql: "secret", token: "secret" },
};
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "audit-"));
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"] });
  probe.mockReset().mockResolvedValue([{ exists: true }]);
  write.mockReset().mockResolvedValue({ count: 1 });
});
afterEach(async () => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.resetModules();
  await rm(root, { recursive: true, force: true });
});

it.each(["rest:command.invalid", "agents:command.rpc_error"])(
  "should preserve %s and UUID across restart without payload",
  async (eventType) => {
    probe.mockRejectedValueOnce(new Error("offline"));
    const audit = await load();
    const requestId = "c97477b0-65a9-4fd0-a94c-7b4a5b46d322";
    await audit.recordSocketAuditEvent({ ...event, eventType, requestId });
    await audit.flushPendingSocketAuditEvents();
    const [dir] = await readdir(root);
    const [name] = await readdir(join(root, dir!));
    expect(await readFile(join(root, dir!, name!), "utf8")).not.toContain("secret");
    await (await load()).flushPendingSocketAuditEvents();
    expect(write).toHaveBeenCalledWith({
      data: [expect.objectContaining({ eventType, requestId })],
      skipDuplicates: true,
    });
  },
);

it("should restore only safe audit metadata after an offline probe and restart", async () => {
  probe.mockRejectedValueOnce(new Error("offline"));
  const audit = await load();
  const time = Date.now();
  await audit.recordSocketAuditEvent(event);
  await audit.flushPendingSocketAuditEvents();
  expect(write).not.toHaveBeenCalled();
  const [directory] = await readdir(root);
  const dir = join(root, directory!);
  const [name] = await readdir(dir);
  const body = await readFile(join(dir, name!), "utf8");
  expect(body).not.toContain("secret");
  const [saved] = JSON.parse(body);
  expect(new Date(saved.createdAt).getTime()).toBe(time);
  await (await load("two")).flushPendingSocketAuditEvents();
  expect(write).not.toHaveBeenCalled();
  await (await load()).flushPendingSocketAuditEvents();
  expect(write).toHaveBeenCalledWith({
    data: [expect.objectContaining({ id: saved.id, createdAt: new Date(time) })],
    skipDuplicates: true,
  });
  expect(await readdir(dir)).toEqual([]);
});

it.each(["write", "probe"])("should recover without new traffic after %s failure", async (kind) => {
  const audit = await load();
  if (kind === "write")
    write.mockRejectedValueOnce(new Error("ack lost")).mockResolvedValueOnce({ count: 0 });
  else probe.mockResolvedValueOnce([{ exists: false }]);
  await audit.recordSocketAuditEvent(event);
  await audit.flushPendingSocketAuditEvents();
  expect(audit.getSocketAuditMetricsSnapshot().spoolFiles).toBe(1);
  vi.advanceTimersByTime(31_000);
  await vi.waitFor(() => expect(audit.getSocketAuditMetricsSnapshot().spoolFiles).toBe(0));
  expect(write).toHaveBeenCalledTimes(kind === "write" ? 2 : 1);
  expect(write.mock.calls.at(-1)?.[0]).toEqual(write.mock.calls[0]?.[0]);
});

it("should serialize overlapping flushes and enforce both limits while offline", async () => {
  const audit = await load();
  probe.mockResolvedValue([{ exists: false }]);
  await Promise.all([event, event, event].map(audit.recordSocketAuditEvent));
  await Promise.all([audit.flushPendingSocketAuditEvents(), audit.flushPendingSocketAuditEvents()]);
  expect(probe).toHaveBeenCalledTimes(1);
  await audit.recordSocketAuditEvent(event);
  await audit.flushPendingSocketAuditEvents();
  expect(audit.getSocketAuditMetricsSnapshot()).toMatchObject({
    spoolFiles: 1,
    writesDroppedOverflow: 2,
  });
});

it("should report disk errors and keep the bounded memory buffer for recovery", async () => {
  const file = join(root, "file");
  await writeFile(file, "x");
  const audit = await load("one", file);
  await audit.recordSocketAuditEvent(event);
  await audit.flushPendingSocketAuditEvents();
  expect(audit.getSocketAuditMetricsSnapshot()).toMatchObject({ spoolErrors: 1, queuedEvents: 1 });
  expect(write).not.toHaveBeenCalled();
});

it.each(["files", "bytes"])(
  "should count quarantine toward %s and measure backlog across restart",
  async (limit) => {
    const audit = await load();
    probe.mockResolvedValue([{ exists: false }]);
    await audit.recordSocketAuditEvent(event);
    await audit.flushPendingSocketAuditEvents();
    const dir = join(root, (await readdir(root))[0]!);
    const [name] = await readdir(dir);
    const size = (await readFile(join(dir, name!))).length;
    expect(audit.getSocketAuditMetricsSnapshot().spoolBytes).toBe(size);
    await writeFile(join(dir, "unreadable.bad"), Buffer.alloc(1024 - size));
    vi.advanceTimersByTime(5000);
    const resumed = await load(
      "one",
      root,
      limit === "files" ? 2 : 10,
      limit === "bytes" ? 1024 : 1048576,
    );
    await resumed.recordSocketAuditEvent(event);
    await resumed.flushPendingSocketAuditEvents();
    expect(resumed.getSocketAuditMetricsSnapshot()).toMatchObject({
      spoolBytes: 1024,
      spoolQuarantined: 1,
      spoolFiles: 1,
      spoolOldestSeconds: 5,
      writesDroppedOverflow: 1,
    });
    expect(await readdir(dir)).toHaveLength(2);
  },
);

it("should isolate interrupted files and deliver valid batches after restart", async () => {
  const audit = await load();
  probe.mockResolvedValueOnce([{ exists: false }]);
  await audit.recordSocketAuditEvent(event);
  await audit.flushPendingSocketAuditEvents();
  const dir = join(root, (await readdir(root))[0]!);
  for (const suffix of ["json", "tmp"])
    await writeFile(
      join(dir, "1000000000000-00000000-0000-4000-8000-000000000001." + suffix),
      "[",
      { mode: 0o600 },
    );
  const resumed = await load("one", root, 4);
  await resumed.flushPendingSocketAuditEvents();
  expect(write).toHaveBeenCalledTimes(1);
  expect(resumed.getSocketAuditMetricsSnapshot()).toMatchObject({
    spoolFiles: 0,
    spoolErrors: 2,
    spoolQuarantined: 2,
  });
  expect((await readdir(dir)).filter((name) => name.endsWith(".bad"))).toHaveLength(2);
});

it("should persist another batch even while an acknowledgement is pending", async () => {
  const audit = await load("one", root, 2);
  let finish!: () => void;
  write.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  await audit.recordSocketAuditEvent(event);
  const flush = audit.flushPendingSocketAuditEvents();
  await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  await audit.recordSocketAuditEvent(event);
  vi.advanceTimersByTime(200);
  await vi.waitFor(() => expect(audit.getSocketAuditMetricsSnapshot().spoolFiles).toBe(2));
  finish();
  await flush;
});

it("should report and persist events arriving after the first shutdown flush", async () => {
  const audit = await load();
  audit.stopSocketAuditRetentionScheduler();
  await audit.flushPendingSocketAuditEvents();
  await audit.recordSocketAuditEvent(event);
  vi.useRealTimers();
  expect(await audit.waitForSocketAuditDrain(50)).toEqual({ drained: false, pending: 1 });
  await audit.flushPendingSocketAuditEvents();
  expect(await audit.waitForSocketAuditDrain(50)).toEqual({ drained: true, pending: 0 });
  expect(audit.getSocketAuditMetricsSnapshot()).toMatchObject({ spoolFiles: 1, queuedEvents: 0 });
  expect(write).not.toHaveBeenCalled();
});

it("recovers a returned admission without stop or flush and quarantines a torn tail", async () => {
  const first = await load("one", root, 1, 1048576, true);
  await first.recordSocketAuditEvent(event);
  vi.clearAllTimers();
  const dir = join(root, (await readdir(root))[0]!);
  const path = join(dir, (await readdir(dir))[0]!);
  const line = await readFile(path, "utf8");
  expect(line).not.toContain("secret");
  await writeFile(path, line + '{"id":');
  const resumed = await load();
  await resumed.flushPendingSocketAuditEvents();
  expect(write).toHaveBeenCalledWith({
    data: [expect.objectContaining({ id: JSON.parse(line).id })],
    skipDuplicates: true,
  });
  expect(resumed.getSocketAuditMetricsSnapshot()).toMatchObject({
    spoolQuarantined: 1,
    spoolErrors: 1,
  });
});

it("rotates immediate segments within quota and deduplicates ambiguous acknowledgements across restart", async () => {
  const first = await load("one", root, 2, 1048576, true);
  for (let i = 0; i < 5; i++) await first.recordSocketAuditEvent(event);
  expect(first.getSocketAuditMetricsSnapshot()).toMatchObject({
    spoolFiles: 2,
    queuedEvents: 0,
    writesDroppedOverflow: 1,
  });
  write.mockRejectedValueOnce(new Error("ack lost")).mockResolvedValueOnce({ count: 0 });
  await first.flushPendingSocketAuditEvents();
  vi.clearAllTimers();
  const fresh = await load("one", root, 2, 1048576, true);
  await fresh.flushPendingSocketAuditEvents();
  expect(write).toHaveBeenCalledTimes(3);
  const attempts = write.mock.calls.map(([arg]) => arg);
  expect(attempts.slice(1)).toContainEqual(attempts[0]);
  expect(attempts[0].skipDuplicates).toBe(true);
  expect(fresh.getSocketAuditMetricsSnapshot()).toMatchObject({ spoolFiles: 0, spoolBytes: 0 });
});

it.each([false, true])(
  "reuses a segment across individual writes and retries bounded chunks (restart=%s)",
  async (restart) => {
    const audit = await load("one", root, 1, 1048576, true, 6);
    for (let i = 1; i <= 5; i++) {
      const admission = audit.recordSocketAuditEvent(event);
      // Inspect before yielding even a microtask to the writer.
      const dir = join(root, readdirSync(root)[0]!);
      const files = readdirSync(dir);
      expect(files).toHaveLength(1);
      const lines = readFileSync(join(dir, files[0]!), "utf8");
      expect(lines.split("\n")).toHaveLength(i + 1);
      await admission;
    }
    write.mockResolvedValueOnce({ count: 2 }).mockRejectedValueOnce(new Error("ack lost"));
    await audit.flushPendingSocketAuditEvents();
    expect(audit.getSocketAuditMetricsSnapshot()).toMatchObject({
      spoolFiles: 1,
      writesSucceeded: 2,
    });
    vi.clearAllTimers();
    vi.advanceTimersByTime(31000);
    const recovered = restart ? await load() : audit;
    await recovered.flushPendingSocketAuditEvents();
    const attempts = write.mock.calls.map(([arg]) => arg);
    expect(attempts.map((arg) => arg.data.length)).toEqual(
      restart ? [2, 2, 2, 2, 1] : [2, 2, 2, 1],
    );
    if (restart) expect(attempts[2]).toEqual(attempts[0]);
    expect(attempts.at(-2)).toEqual(attempts[1]);
    expect(attempts.every((arg) => arg.skipDuplicates)).toBe(true);
    expect(recovered.getSocketAuditMetricsSnapshot()).toMatchObject({
      spoolFiles: 0,
      spoolBytes: 0,
      writesSucceeded: 5,
    });
  },
);

it("rejects an immediate admission above the byte limit without persisting partial data", async () => {
  const audit = await load("one", root, 2, 1, true);
  await audit.recordSocketAuditEvent(event);
  expect(audit.getSocketAuditMetricsSnapshot()).toMatchObject({
    spoolBytes: 0,
    spoolFiles: 0,
    writesDroppedOverflow: 1,
  });
});

it("preserves allowed metadata and timestamps when the admission clock changes", async () => {
  const audit = await load("one", root, 2, 1048576, true);
  const time = Date.now();
  const requestId = "00000000-0000-4000-8000-000000000001";
  await audit.recordSocketAuditEvent({
    ...event,
    requestId,
    actorRole: "agent",
    direction: "agent_to_consumer",
  });
  vi.advanceTimersByTime(1);
  await audit.recordSocketAuditEvent({ ...event, actorRole: "secret" });
  await audit.flushPendingSocketAuditEvents();
  const [first, second] = write.mock.calls[0]![0].data;
  expect(first).toMatchObject({
    requestId,
    actorRole: "agent",
    direction: "agent_to_consumer",
    createdAt: new Date(time),
  });
  expect(second).toMatchObject({ requestId: null, actorRole: null, createdAt: new Date(time + 1) });
  expect(JSON.stringify([first, second])).not.toContain("secret");
});

it("admits a bounded batch before returning and replays only the accepted rows", async () => {
  const audit = await load("one", root, 2, 1048576, true);
  const admission = audit.recordSocketAuditEvents(Array.from({ length: 5 }, () => event));
  expect(audit.getSocketAuditMetricsSnapshot()).toMatchObject({
    queuedEvents: 0,
    spoolFiles: 2,
    writesAttempted: 5,
    writesDroppedOverflow: 1,
  });
  await admission;
  vi.clearAllTimers();
  const fresh = await load("one", root, 2);
  await fresh.flushPendingSocketAuditEvents();
  expect(write).toHaveBeenCalledTimes(2);
  expect(fresh.getSocketAuditMetricsSnapshot().writesSucceeded).toBe(4);
  expect(JSON.stringify(write.mock.calls)).not.toContain("secret");
});

it("retains complete lines after a partial batch write and counts the remainder", async () => {
  const fs = await import("node:fs");
  let writes = 0;
  vi.doMock("node:fs", () => ({
    ...fs,
    writeSync: (fd: number, data: Buffer): number => {
      if (writes++ > 0) throw new Error("disk full");
      return fs.writeSync(fd, data, 0, data.indexOf(10) + 2);
    },
  }));
  try {
    const audit = await load("one", root, 3, 1048576, true);
    await audit.recordSocketAuditEvents([event, event, event, event]);
    expect(audit.getSocketAuditMetricsSnapshot()).toMatchObject({
      spoolErrors: 1,
      writesDroppedOverflow: 3,
    });
    vi.clearAllTimers();
    const resumed = await load();
    await resumed.flushPendingSocketAuditEvents();
    expect(resumed.getSocketAuditMetricsSnapshot()).toMatchObject({
      writesSucceeded: 1,
      spoolQuarantined: 1,
    });
  } finally {
    vi.doUnmock("node:fs");
  }
});
