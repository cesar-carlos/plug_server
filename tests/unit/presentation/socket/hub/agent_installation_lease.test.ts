import {
  markRegistrationFrame,
  markRegistrationPull,
} from "../../../../../src/presentation/socket/hub/handshake/registration_pull";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { attachInstallationLease } from "../../../../../src/presentation/socket/hub/handshake/agent_installation_lease";
import type { AgentHubSocket } from "../../../../../src/presentation/socket/hub/handlers/_shared";
import { InMemoryAgentInstallationRepository } from "../../../../../src/infrastructure/repositories/in_memory_agent_installation.repository";

const service = vi.hoisted(() => ({ renew: vi.fn(), release: vi.fn() }));
vi.mock("../../../../../src/shared/di/container", () => ({
  container: { agentInstallationService: service },
}));
const lease = { agentId: "fixture", userId: "owner", lease: "a", version: 1 };
const start = (): EventEmitter & { disconnect: ReturnType<typeof vi.fn> } => {
  const socket = Object.assign(new EventEmitter(), { disconnect: vi.fn() });
  attachInstallationLease(socket as unknown as AgentHubSocket, lease, performance.now());
  return socket;
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});
it("retries a transient storage failure and releases only once on disconnect", async () => {
  service.renew.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(true);
  const socket = start();
  await vi.advanceTimersByTimeAsync(48000);
  expect(socket.disconnect).not.toHaveBeenCalled();
  expect(service.renew).toHaveBeenCalledTimes(3);
  socket.emit("disconnect");
  await vi.advanceTimersByTimeAsync(60000);
  expect(service.renew).toHaveBeenCalledTimes(3);
  expect(service.release).toHaveBeenCalledExactlyOnceWith(lease);
});
it("disconnects before lease expiry when storage never replies", async () => {
  service.renew.mockReturnValue(new Promise(() => undefined));
  const socket = start();
  await vi.advanceTimersByTimeAsync(45000);
  expect(socket.disconnect).toHaveBeenCalledWith(true);
  expect(service.release).toHaveBeenCalledExactlyOnceWith(lease);
});
it("disconnects immediately when a lease is no longer valid", async () => {
  service.renew.mockResolvedValue(false);
  const socket = start();
  await vi.advanceTimersByTimeAsync(20001);
  expect(socket.disconnect).toHaveBeenCalledWith(true);
  expect(service.release).toHaveBeenCalledExactlyOnceWith(lease);
});
it("allows only one claim across writers and ignores stale renewals and disconnects", async () => {
  const repo = new InMemoryAgentInstallationRepository();
  const rotation = {
    agentId: lease.agentId,
    userId: lease.userId,
    expectedInstallationVersion: 0,
    installationId: "first",
    installationHash: "hash",
    credentialsUpdatedAt: new Date(),
  };
  expect(await repo.rotate(rotation)).toBe(true);
  const other = { ...lease, lease: "b" };
  expect(await Promise.all([repo.claim(lease, false), repo.claim(other, true)])).toEqual([
    true,
    false,
  ]);
  expect(await repo.rotate({ ...rotation, expectedInstallationVersion: 1 })).toBe(false);
  await vi.advanceTimersByTimeAsync(61000);
  expect(await repo.claim(other, false)).toBe(true);
  expect(await repo.renew(lease)).toBe(false);
  await repo.release(lease);
  expect(await repo.renew(other)).toBe(true);
});

it.each([false, true])(
  "only exempts the original registration frame and its ACK retries (copy=%s)",
  (copy) => {
    const provisional = { ...lease, version: 0 };
    const events = new EventEmitter();
    const socket = Object.assign(events, {
      onAnyOutgoing(listener: (event: string, frame: unknown) => void) {
        events.on("outgoing", listener);
      },
    });
    attachInstallationLease(socket as unknown as AgentHubSocket, provisional, performance.now());
    const command = { method: "agent.getProfile", id: "same-id" };
    const frame = { data: command };
    markRegistrationPull(command);
    markRegistrationFrame(command, frame);
    socket.emit("outgoing", "rpc:request", frame);
    socket.emit("outgoing", "rpc:request", frame);
    if (copy) {
      const other = structuredClone(frame);
      markRegistrationFrame(other.data, other);
      socket.emit("outgoing", "rpc:request", other);
    }
    socket.emit("disconnect");
    if (copy) expect(service.release).toHaveBeenCalledExactlyOnceWith(provisional, true);
    else expect(service.release).toHaveBeenCalledExactlyOnceWith(provisional);
  },
);
