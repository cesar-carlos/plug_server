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
): Promise<typeof AuditService> => {
  vi.resetModules();
  vi.doMock("../../../../src/shared/config/env", () => ({
    env: {
      socketAuditSpoolDir: folder,
      hubInstanceId: instance,
      socketAuditSpoolMaxFiles: files,
      socketAuditSpoolMaxBytes: bytes,
      socketAuditMaxQueue: 2,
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
