import { describe, expect, it, vi } from "vitest";

const mockEnv = vi.hoisted(() => ({
  hubInstanceId: "hub-local",
  agentHubBridgeForwardTimeoutMs: 30_000,
  agentHubClusterInstanceIds: [] as string[],
}));

vi.mock("../../../../src/shared/config/env", () => ({
  env: mockEnv,
}));

import {
  createDispatchOrForwardRpcCommand,
  installBridgeCommandSubscriber,
  type AgentHubBridgeForwardDeps,
} from "../../../../src/application/services/agent_hub_bridge_forward.service";
import {
  AgentResponseInterruptedError,
  AgentDisconnectedBeforeDispatchError,
} from "../../../../src/shared/errors/agent_disconnected_before_dispatch.error";
import { notFound } from "../../../../src/shared/errors/http_errors";
import { logger } from "../../../../src/shared/utils/logger";

const buildDeps = (
  overrides: Partial<AgentHubBridgeForwardDeps> = {},
): AgentHubBridgeForwardDeps => ({
  presence: {
    isEnabled: true,
    upsert: vi.fn(),
    touch: vi.fn(),
    removeIfSocketMatches: vi.fn(),
    removeIfHubInstanceMatches: vi.fn(),
    resolveRoute: vi.fn().mockResolvedValue({ hubInstanceId: "hub-remote" }),
    resolveRoutes: vi.fn(async () => new Map()),
  },
  isAgentRegisteredLocally: vi.fn().mockReturnValue(false),
  hasKnownAgentId: vi.fn().mockReturnValue(true),
  localDispatch: vi.fn().mockResolvedValue({
    requestId: "req-1",
    response: { ok: true },
  }),
  publishCommand: vi.fn().mockResolvedValue(true),
  publishReply: vi.fn().mockResolvedValue(true),
  waitForReply: vi.fn(async (_id, _timeout, publish: () => Promise<boolean>) => {
    await publish();
    return JSON.stringify({
      kind: "success",
      result: { requestId: "fwd-1", response: { forwarded: true } },
    });
  }),
  onBridgeCommand: vi.fn(),
  ...overrides,
});

it("keeps guarded SQL away from Redis peers that may predate enforcement", async () => {
  const deps = buildDeps();
  const dispatch = createDispatchOrForwardRpcCommand(deps);
  const params = { sql: "SELECT id FROM fixture", database: "fixture", client_token: "fixture" };
  for (const command of [
    {
      jsonrpc: "2.0",
      method: "sql.execute",
      id: 1,
      params: { ...params, options: { read_only: true } },
    },
    {
      jsonrpc: "2.0",
      method: "sql.describeQuery",
      id: 2,
      params: { ...params, contractVersion: 1 },
    },
  ] as const) {
    await expect(dispatch({ agentId: "agent", command })).rejects.toMatchObject({
      code: "CAPABILITY_UNAVAILABLE",
      details: { origin: "hub", retryable: false },
    });
  }
  expect(deps.publishCommand).not.toHaveBeenCalled();
  expect(deps.localDispatch).not.toHaveBeenCalled();
});

describe("installBridgeCommandSubscriber", () => {
  it("preserves only public dispatch uncertainty across the owner reply", async () => {
    const subscribe = vi.fn<(handler: (message: string) => void) => void>();
    const owner = buildDeps({
      onBridgeCommand: subscribe,
      localDispatch: vi.fn().mockRejectedValue(new AgentResponseInterruptedError()),
    });
    installBridgeCommandSubscriber(owner);
    const deps = buildDeps({
      waitForReply: async (_id, _timeout, publish) => {
        await publish();
        const [receive] = subscribe.mock.calls[0]!;
        receive(vi.mocked(deps.publishCommand).mock.calls[0]![1]);
        await vi.waitFor(() => expect(owner.publishReply).toHaveBeenCalledOnce());
        return vi.mocked(owner.publishReply).mock.calls[0]![1];
      },
    });
    await expect(
      createDispatchOrForwardRpcCommand(deps)({
        agentId: "agent-1",
        command: { jsonrpc: "2.0", method: "sql.execute", id: "1", params: { sql: "SELECT 1" } },
      }),
    ).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      statusCode: 503,
      details: { commandDispatched: true, outcomeUnknown: true },
    });
    expect(owner.localDispatch).toHaveBeenCalledOnce();
  });

  it("reports a failed owner reply without an unhandled rejection or a second dispatch", async () => {
    const subscribe = vi.fn<(handler: (message: string) => void) => void>();
    const deps = buildDeps({
      onBridgeCommand: subscribe,
      publishReply: vi.fn().mockRejectedValue(new Error("private Redis connection details")),
    });
    const warning = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      installBridgeCommandSubscriber(deps);
      const [receive] = subscribe.mock.calls[0]!;
      receive(
        JSON.stringify({
          kind: "bridge_forward_command",
          correlationId: "test-reply",
          agentId: "agent-1",
          command: { jsonrpc: "2.0", method: "agent.getHealth", id: "1", params: {} },
        }),
      );
      await vi.waitFor(() =>
        expect(warning).toHaveBeenCalledWith("agent_hub_bridge_reply_publish_failed", {
          correlationId: "test-reply",
          agentId: "agent-1",
        }),
      );
      expect(deps.localDispatch).toHaveBeenCalledOnce();
      expect(deps.publishReply).toHaveBeenCalledOnce();
    } finally {
      warning.mockRestore();
    }
  });
});

describe("createDispatchOrForwardRpcCommand", () => {
  it.each(["timeout", "owner"] as const)(
    "preserves action reconciliation metadata on an uncertain %s reply",
    async (outcome) => {
      const deps = buildDeps({
        waitForReply: async (_id, _timeout, publish) => {
          await publish();
          if (outcome === "timeout") throw new Error("Bridge forward reply timed out");
          return JSON.stringify({
            kind: "error",
            code: "ACTION_OUTCOME_UNKNOWN",
            statusCode: 503,
            message: "Reconcile the execution",
          });
        },
      });
      await expect(
        createDispatchOrForwardRpcCommand(deps)({
          agentId: "agent-1",
          command: {
            jsonrpc: "2.0",
            id: "1",
            method: "agent.action.cancel",
            params: { execution_id: "exec-1", trace_id: "trace-1", client_token: "fixture" },
          },
        }),
      ).rejects.toMatchObject({
        code: "ACTION_OUTCOME_UNKNOWN",
        details: {
          retryable: false,
          outcome_unknown: true,
          phase: "await_response",
          origin: "hub",
          recovery: "reconcile_execution",
        },
      });
      expect(deps.publishCommand).toHaveBeenCalledOnce();
    },
  );

  it("does not replay a protected operation on a peer after an owner 404", async () => {
    mockEnv.agentHubClusterInstanceIds = ["hub-local", "hub-remote", "hub-next"];
    try {
      const deps = buildDeps({
        waitForReply: async (_id, _timeout, publish) => {
          await publish();
          return JSON.stringify({ kind: "error", statusCode: 404, message: "Unknown operation" });
        },
      });
      await expect(
        createDispatchOrForwardRpcCommand(deps)({
          agentId: "agent-1",
          command: {
            jsonrpc: "2.0",
            id: "1",
            method: "sql.operation.cancel",
            params: {
              contractVersion: 1,
              operationId: "11111111-1111-4111-8111-111111111111",
              fingerprint: "a".repeat(64),
              sourcePhysicalId: "b".repeat(64),
              database: "fixture",
              client_token: "fixture",
            },
          },
        }),
      ).rejects.toMatchObject({ statusCode: 404 });
      expect(deps.publishCommand).toHaveBeenCalledOnce();
    } finally {
      mockEnv.agentHubClusterInstanceIds = [];
    }
  });

  it("dispatches locally when the agent is on this replica", async () => {
    const localDispatch = vi.fn().mockResolvedValue({ requestId: "local", response: {} });
    const dispatch = createDispatchOrForwardRpcCommand(
      buildDeps({
        isAgentRegisteredLocally: vi.fn().mockReturnValue(true),
        localDispatch,
      }),
    );

    await dispatch({
      agentId: "agent-1",
      command: { jsonrpc: "2.0", method: "sql.execute", id: "1", params: { sql: "SELECT 1" } },
    });

    expect(localDispatch).toHaveBeenCalledOnce();
  });

  it("forwards to the owning hub when presence routes elsewhere", async () => {
    const deps = buildDeps();
    const dispatch = createDispatchOrForwardRpcCommand(deps);

    const result = await dispatch({
      agentId: "agent-1",
      command: { jsonrpc: "2.0", method: "sql.execute", id: "1", params: { sql: "SELECT 1" } },
    });

    expect(deps.publishCommand).toHaveBeenCalledWith("hub-remote", expect.any(String));
    expect(result).toEqual({ requestId: "fwd-1", response: { forwarded: true } });
  });

  it.each([true, false])(
    "marks uncertain forwarding only after publication (published=%s)",
    async (published) => {
      const deps = buildDeps({
        publishCommand: vi.fn().mockResolvedValue(published),
        waitForReply: async (_id, _timeout, publish) => {
          await publish();
          throw new Error("Bridge forward reply timed out");
        },
      });
      const response = createDispatchOrForwardRpcCommand(deps)({
        agentId: "a",
        command: { method: "rpc.discover", jsonrpc: "2.0", id: "1" },
      });
      await expect(response).rejects.toMatchObject({
        code: "SERVICE_UNAVAILABLE",
        statusCode: 503,
        details: published ? { commandDispatched: true, outcomeUnknown: true } : undefined,
      });
      expect(deps.publishCommand).toHaveBeenCalledOnce();
    },
  );

  it("does not resend a command to peers after an ambiguous timeout", async () => {
    mockEnv.agentHubClusterInstanceIds = ["hub-local", "hub-remote", "hub-next"];
    try {
      const deps = buildDeps({
        waitForReply: vi.fn(async (_id, _timeout, publish: () => Promise<boolean>) => {
          await publish();
          throw new Error("Bridge forward reply timed out");
        }),
      });
      const dispatch = createDispatchOrForwardRpcCommand(deps);
      await expect(
        dispatch({
          agentId: "agent-1",
          command: { jsonrpc: "2.0", method: "sql.execute", id: "1", params: { sql: "SELECT 1" } },
        }),
      ).rejects.toThrow(/timed out/);
      expect(deps.publishCommand).toHaveBeenCalledOnce();
    } finally {
      mockEnv.agentHubClusterInstanceIds = [];
    }
  });

  it("keeps an uncertain SQL execution non-retryable when the owner reply is lost", async () => {
    const deps = buildDeps({
      waitForReply: vi.fn(async (_id, _timeout, publish: () => Promise<boolean>) => {
        await publish();
        throw new Error("Bridge forward reply timed out");
      }),
    });
    await expect(
      createDispatchOrForwardRpcCommand(deps)({
        agentId: "agent-1",
        command: {
          jsonrpc: "2.0",
          id: "1",
          method: "sql.operation.execute",
          params: {
            contractVersion: 1,
            operationId: "11111111-1111-4111-8111-111111111111",
            fingerprint: "a".repeat(64),
            sourcePhysicalId: "b".repeat(64),
            database: "fixture",
            client_token: "fixture",
            timeoutMs: 1000,
            maxAffectedRows: 1,
            steps: [
              {
                id: "write",
                effect: "update",
                sql: "UPDATE fixture SET value=:value WHERE id=:id",
                params: {},
                outputs: {},
                affectedRows: { min: 1, max: 1 },
              },
            ],
          },
        },
      }),
    ).rejects.toMatchObject({
      code: "SQL_OPERATION_OUTCOME_UNKNOWN",
      details: { retryable: false, outcome_unknown: true },
    });
    expect(deps.publishCommand).toHaveBeenCalledOnce();
  });

  it("should distinguish an absent route from a remote stream needing affinity", async () => {
    const deps = buildDeps();
    vi.mocked(deps.presence.resolveRoute).mockResolvedValue(null);
    const dispatch = createDispatchOrForwardRpcCommand(deps);
    await expect(
      dispatch({
        agentId: "agent-1",
        command: { jsonrpc: "2.0", method: "rpc.discover", id: "1" },
        streamHandlers: {},
      }),
    ).rejects.toBeInstanceOf(AgentDisconnectedBeforeDispatchError);
    expect(deps.publishCommand).not.toHaveBeenCalled();
    expect(deps.localDispatch).not.toHaveBeenCalled();
  });

  it.each([true, false])("fails closed on a presence read failure (stream=%s)", async (stream) => {
    const deps = buildDeps();
    vi.mocked(deps.presence.resolveRoute).mockRejectedValue(new Error("private topology"));
    await expect(
      createDispatchOrForwardRpcCommand(deps)({
        agentId: "agent-1",
        command: { jsonrpc: "2.0", method: "rpc.discover", id: "1" },
        ...(stream ? { streamHandlers: {} } : {}),
      }),
    ).rejects.toMatchObject({ statusCode: 503, message: "Agent presence unavailable" });
    expect(deps.publishCommand).not.toHaveBeenCalled();
    expect(deps.localDispatch).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "rechecks cancellation before local dispatch after a presence read (abort=%s)",
    async (abort) => {
      const deps = buildDeps();
      const controller = new AbortController();
      vi.mocked(deps.presence.resolveRoute).mockImplementationOnce(async () => {
        vi.mocked(deps.isAgentRegisteredLocally).mockReturnValue(true);
        if (abort) controller.abort();
        return null;
      });
      const result = createDispatchOrForwardRpcCommand(deps)({
        agentId: "agent-1",
        command: { jsonrpc: "2.0", method: "rpc.discover", id: "1" },
        streamHandlers: {},
        signal: controller.signal,
      });
      if (abort) await expect(result).rejects.toMatchObject({ statusCode: 503 });
      else await expect(result).resolves.toMatchObject({ requestId: "req-1" });
      expect(deps.publishCommand).not.toHaveBeenCalled();
      expect(deps.localDispatch).toHaveBeenCalledTimes(abort ? 0 : 1);
    },
  );

  it("refuses remote forward when streamHandlers are bound (live streaming needs sticky)", async () => {
    const deps = buildDeps();
    const dispatch = createDispatchOrForwardRpcCommand(deps);

    await expect(
      dispatch({
        agentId: "agent-1",
        command: { jsonrpc: "2.0", method: "sql.execute", id: "1", params: { sql: "SELECT 1" } },
        streamHandlers: { onChunk: () => undefined, onComplete: () => undefined },
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      message: expect.stringContaining("live streaming"),
    });
    expect(deps.publishCommand).not.toHaveBeenCalled();
  });

  it("still dispatches locally with streamHandlers when the agent is on this replica", async () => {
    const localDispatch = vi.fn().mockResolvedValue({ requestId: "local", response: {} });
    const dispatch = createDispatchOrForwardRpcCommand(
      buildDeps({
        isAgentRegisteredLocally: vi.fn().mockReturnValue(true),
        localDispatch,
      }),
    );

    await dispatch({
      agentId: "agent-1",
      command: { jsonrpc: "2.0", method: "sql.execute", id: "1", params: { sql: "SELECT 1" } },
      streamHandlers: { onChunk: () => undefined, onComplete: () => undefined },
    });

    expect(localDispatch).toHaveBeenCalledOnce();
  });

  it("throws agent_offline when known agent has no presence route", async () => {
    const dispatch = createDispatchOrForwardRpcCommand(
      buildDeps({
        presence: {
          isEnabled: true,
          upsert: vi.fn(),
          touch: vi.fn(),
          removeIfSocketMatches: vi.fn(),
          removeIfHubInstanceMatches: vi.fn(),
          resolveRoute: vi.fn().mockResolvedValue(null),
          resolveRoutes: vi.fn(async () => new Map()),
        },
        hasKnownAgentId: vi.fn().mockReturnValue(true),
      }),
    );

    await expect(
      dispatch({
        agentId: "agent-1",
        command: { jsonrpc: "2.0", method: "sql.execute", id: "1", params: { sql: "SELECT 1" } },
      }),
    ).rejects.toBeInstanceOf(AgentDisconnectedBeforeDispatchError);
  });

  it("clears stale local presence and forwards when the agent moved to another hub", async () => {
    const resolveRoute = vi
      .fn()
      .mockResolvedValueOnce({ hubInstanceId: "hub-local" })
      .mockResolvedValueOnce({ hubInstanceId: "hub-remote" });
    const deps = buildDeps({
      presence: {
        isEnabled: true,
        upsert: vi.fn(),
        touch: vi.fn(),
        removeIfSocketMatches: vi.fn(),
        removeIfHubInstanceMatches: vi.fn(),
        resolveRoute,
        resolveRoutes: vi.fn(async () => new Map()),
      },
      isAgentRegisteredLocally: vi.fn().mockReturnValue(false),
    });
    const dispatch = createDispatchOrForwardRpcCommand(deps);

    await dispatch({
      agentId: "agent-1",
      command: { jsonrpc: "2.0", method: "sql.execute", id: "1", params: { sql: "SELECT 1" } },
    });

    expect(deps.presence.removeIfHubInstanceMatches).toHaveBeenCalledWith("agent-1", "hub-local");
    expect(deps.publishCommand).toHaveBeenCalledWith("hub-remote", expect.any(String));
  });

  it("throws agent_offline when stale local presence cannot be re-routed", async () => {
    const resolveRoute = vi
      .fn()
      .mockResolvedValueOnce({ hubInstanceId: "hub-local" })
      .mockResolvedValue(null);
    const dispatch = createDispatchOrForwardRpcCommand(
      buildDeps({
        presence: {
          isEnabled: true,
          upsert: vi.fn(),
          touch: vi.fn(),
          removeIfSocketMatches: vi.fn(),
          removeIfHubInstanceMatches: vi.fn(),
          resolveRoute,
          resolveRoutes: vi.fn(async () => new Map()),
        },
        isAgentRegisteredLocally: vi.fn().mockReturnValue(false),
        hasKnownAgentId: vi.fn().mockReturnValue(true),
      }),
    );

    await expect(
      dispatch({
        agentId: "agent-1",
        command: { jsonrpc: "2.0", method: "sql.execute", id: "1", params: { sql: "SELECT 1" } },
      }),
    ).rejects.toBeInstanceOf(AgentDisconnectedBeforeDispatchError);
  });

  it("forwards to a cluster peer when presence has no route", async () => {
    mockEnv.agentHubClusterInstanceIds = ["hub-local", "hub-peer"];
    const deps = buildDeps({
      presence: {
        isEnabled: true,
        upsert: vi.fn(),
        touch: vi.fn(),
        removeIfSocketMatches: vi.fn(),
        removeIfHubInstanceMatches: vi.fn(),
        resolveRoute: vi.fn().mockResolvedValue(null),
        resolveRoutes: vi.fn(async () => new Map()),
      },
    });
    const dispatch = createDispatchOrForwardRpcCommand(deps);

    const result = await dispatch({
      agentId: "agent-1",
      command: { jsonrpc: "2.0", method: "sql.execute", id: "1", params: { sql: "SELECT 1" } },
    });

    expect(deps.publishCommand).toHaveBeenCalledWith("hub-peer", expect.any(String));
    expect(result).toEqual({ requestId: "fwd-1", response: { forwarded: true } });
    mockEnv.agentHubClusterInstanceIds = [];
  });

  it("throws not found for unknown agents without a route", async () => {
    const dispatch = createDispatchOrForwardRpcCommand(
      buildDeps({
        presence: {
          isEnabled: true,
          upsert: vi.fn(),
          touch: vi.fn(),
          removeIfSocketMatches: vi.fn(),
          removeIfHubInstanceMatches: vi.fn(),
          resolveRoute: vi.fn().mockResolvedValue(null),
          resolveRoutes: vi.fn(async () => new Map()),
        },
        hasKnownAgentId: vi.fn().mockReturnValue(false),
      }),
    );

    await expect(
      dispatch({
        agentId: "agent-unknown",
        command: { jsonrpc: "2.0", method: "sql.execute", id: "1", params: { sql: "SELECT 1" } },
      }),
    ).rejects.toMatchObject(notFound("Agent agent-unknown"));
  });
});
