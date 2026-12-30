import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import type * as Config from "../../../src/shared/config/env";
import { datasetProfiles } from "../../performance/dataset_bench_report";
import { measure } from "../../performance/dataset_bench_workload";

const { io, registered } = vi.hoisted(() => ({ io: vi.fn(), registered: vi.fn() }));
vi.mock("socket.io-client", () => ({ io }));
vi.mock("../../../src/infrastructure/database/prisma/client", () => ({}));
vi.mock("../../../src/presentation/socket/hub/registries/agent_registry", () => ({
  agentRegistry: { isRegistered: registered, getProtocolReadiness: () => ({ ready: true }) },
}));
vi.mock("../../../src/shared/config/env", async (original) => {
  const { env } = await original<typeof Config>();
  return {
    env: {
      ...env,
      nodeEnv: "test",
      emailSenderMode: "noop",
      persistenceMode: "prisma",
      databaseUrl: "postgresql://127.0.0.1/datasets_test",
    },
  };
});

it.each([false, true])(
  "waits for the last priming session before reuse (rejected=%s)",
  async (rejected) => {
    const socket = new EventEmitter();
    const register = vi.fn(() => {
      if (rejected) socket.emit("agent:register_error", { reason: "session_active" });
      socket.emit("agent:capabilities");
    });
    socket.on("agent:register", register);
    registered.mockReset().mockReturnValueOnce(true).mockReturnValue(false);
    io.mockReturnValueOnce(
      Object.assign(socket, {
        connect: () => socket.emit("connection:ready"),
        disconnect: () => socket.emit("disconnect"),
      }),
    );
    const measurement = measure("http://127.0.0.1", datasetProfiles[3], {
      fixture: {
        agentId: "fixture",
        token: "test",
        jwt: "test",
        credential: "test",
        tokens: new Map(),
      },
      samples: 0,
      warmups: 0,
    });
    if (rejected) await expect(measurement).rejects.toThrow(/registration rejected/);
    else await expect(measurement).resolves.toMatchObject({ dispatches: 0 });
    expect(registered).toHaveBeenCalledTimes(2);
    expect(registered.mock.invocationCallOrder[1]).toBeLessThan(
      register.mock.invocationCallOrder[0]!,
    );
    expect(register).toHaveBeenCalledTimes(1);
    for (const event of [
      "agent:register_error",
      "disconnect",
      "connect_error",
      "agent:capabilities",
    ])
      expect(socket.listenerCount(event)).toBe(0);
  },
);
