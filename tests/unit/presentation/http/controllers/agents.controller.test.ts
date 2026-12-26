import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Response } from "express";

import {
  listConnectedAgents,
  proxyCommandToAgent,
} from "../../../../../src/presentation/http/controllers/agents.controller";
import { executeAuthorizedAgentCommand } from "../../../../../src/application/agent_commands/execute_authorized_agent_command";
import { env } from "../../../../../src/shared/config/env";
import { logger } from "../../../../../src/shared/utils/logger";
import { serviceUnavailable } from "../../../../../src/shared/errors/http_errors";
import { AgentDisconnectedBeforeDispatchError } from "../../../../../src/shared/errors/agent_disconnected_before_dispatch.error";
import { errorMiddleware } from "../../../../../src/presentation/http/middlewares/error.middleware";

const mockListConnectedAgents = vi.fn();
const mockGetAgentsNamespaceConnectionCount = vi.fn();
const mockGetDispatchCommand = vi.fn();
const mockListAgentIdsByUserId = vi.fn();

vi.mock("../../../../../src/shared/di/container", () => ({
  container: {
    restAgentBridgeService: {
      listConnectedAgents: (...args: unknown[]) => mockListConnectedAgents(...args),
      getAgentsNamespaceConnectionCount: (...args: unknown[]) =>
        mockGetAgentsNamespaceConnectionCount(...args),
      getDispatchCommand: (...args: unknown[]) => mockGetDispatchCommand(...args),
    },
    userAgentService: {
      listAgentIdsByUserId: (...args: unknown[]) => mockListAgentIdsByUserId(...args),
    },
    agentAccessService: {},
  },
}));

vi.mock("../../../../../src/application/agent_commands/execute_authorized_agent_command", () => ({
  executeAuthorizedAgentCommand: vi.fn(),
}));

const mockedExecuteAuthorizedAgentCommand = vi.mocked(executeAuthorizedAgentCommand);

describe("agents.controller", () => {
  beforeEach(() => {
    mockListConnectedAgents.mockReset();
    mockGetAgentsNamespaceConnectionCount.mockReset();
    mockGetDispatchCommand.mockReset();
    mockListAgentIdsByUserId.mockReset();
    mockedExecuteAuthorizedAgentCommand.mockReset();
    mockGetDispatchCommand.mockReturnValue(vi.fn());
  });

  describe("listConnectedAgents", () => {
    it("should return connected agents filtered by user visibility", async () => {
      mockListConnectedAgents.mockReturnValue([
        {
          agentId: "agent-a",
          userId: "user-1",
          capabilities: {},
          connectedAt: "2026-01-01T00:00:00.000Z",
          lastSeenAt: "2026-01-01T00:00:01.000Z",
        },
        {
          agentId: "agent-b",
          userId: "user-1",
          capabilities: {},
          connectedAt: "2026-01-01T00:00:00.000Z",
          lastSeenAt: "2026-01-01T00:00:01.000Z",
        },
      ]);
      mockListAgentIdsByUserId.mockResolvedValue(["agent-a"]);

      const request = { headers: {} } as unknown as Parameters<typeof listConnectedAgents>[0];
      const response = {
        locals: {
          authUser: { sub: "user-1", role: "user" },
          validated: { query: {} },
        },
        app: { get: vi.fn() },
        getHeader: vi.fn(),
        type: vi.fn().mockReturnThis(),
        send: vi.fn(),
        setHeader: vi.fn(),
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
      } as unknown as Response;

      await listConnectedAgents(request, response, vi.fn());

      expect(mockListConnectedAgents).toHaveBeenCalledOnce();
      expect(mockListConnectedAgents).toHaveBeenCalledWith(new Set(["agent-a"]));
      expect(mockListAgentIdsByUserId).toHaveBeenCalledWith("user-1");
      expect(response.status).toHaveBeenCalledWith(200);
      expect(JSON.parse(vi.mocked(response.send).mock.calls[0]![0] as string)).toEqual({
        agents: [
          {
            agentId: "agent-a",
            userId: "user-1",
            capabilities: {},
            connectedAt: "2026-01-01T00:00:00.000Z",
            lastSeenAt: "2026-01-01T00:00:01.000Z",
          },
        ],
        count: 1,
      });
    });

    it("should include admin diagnostic socket count outside production", async () => {
      mockListConnectedAgents.mockReturnValue([]);
      mockGetAgentsNamespaceConnectionCount.mockReturnValue(3);

      const previousNodeEnv = env.nodeEnv;
      Object.defineProperty(env, "nodeEnv", { value: "development", configurable: true });

      const request = { headers: {} } as unknown as Parameters<typeof listConnectedAgents>[0];
      const response = {
        locals: {
          authUser: { sub: "admin-1", role: "admin" },
          activeAccountUserSnapshot: { role: "admin" },
          validated: { query: {} },
        },
        app: { get: vi.fn() },
        getHeader: vi.fn(),
        type: vi.fn().mockReturnThis(),
        send: vi.fn(),
        setHeader: vi.fn(),
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
      } as unknown as Response;

      await listConnectedAgents(request, response, vi.fn());

      expect(mockGetAgentsNamespaceConnectionCount).toHaveBeenCalledOnce();
      expect(JSON.parse(vi.mocked(response.send).mock.calls[0]![0] as string)).toEqual({
        agents: [],
        count: 0,
        _diagnostic: { socketConnectionsInAgentsNamespace: 3 },
      });

      Object.defineProperty(env, "nodeEnv", { value: previousNodeEnv, configurable: true });
    });

    it("does not treat a stale admin JWT as global catalog visibility", async () => {
      mockListConnectedAgents.mockReturnValue([
        {
          agentId: "agent-a",
          userId: "admin-1",
          capabilities: {},
          connectedAt: "2026-01-01T00:00:00.000Z",
          lastSeenAt: "2026-01-01T00:00:01.000Z",
        },
        {
          agentId: "agent-other",
          userId: "other",
          capabilities: {},
          connectedAt: "2026-01-01T00:00:00.000Z",
          lastSeenAt: "2026-01-01T00:00:01.000Z",
        },
      ]);
      mockListAgentIdsByUserId.mockResolvedValue(["agent-a"]);

      const request = { headers: {} } as unknown as Parameters<typeof listConnectedAgents>[0];
      const response = {
        locals: {
          authUser: { sub: "admin-1", role: "admin" },
          activeAccountUserSnapshot: { role: "user" },
          validated: { query: {} },
        },
        app: { get: vi.fn() },
        getHeader: vi.fn(),
        type: vi.fn().mockReturnThis(),
        send: vi.fn(),
        setHeader: vi.fn(),
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
      } as unknown as Response;

      await listConnectedAgents(request, response, vi.fn());

      expect(mockListConnectedAgents).toHaveBeenCalledWith(new Set(["agent-a"]));
      expect(mockGetAgentsNamespaceConnectionCount).not.toHaveBeenCalled();
    });
  });

  describe("proxyCommandToAgent", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("should log an aborted HTTP wait once without sending a 503 or leaking command data", async () => {
      vi.spyOn(logger, "isLevelEnabled").mockReturnValue(true);
      const info = vi.spyOn(logger, "info").mockImplementation(() => undefined);
      const next = vi.fn();
      const response = {
        locals: {
          requestId: "private-http",
          authUser: { sub: "private-user", role: "user" },
          validated: {
            body: {
              agentId: "private-agent",
              command: {
                id: "private-id",
                method: "sql.execute",
                params: { sql: "private-sql", client_token: "private-token" },
              },
            },
          },
        },
        writableEnded: false,
        once: vi.fn(),
        status: vi.fn(),
        json: vi.fn(),
      } as unknown as Response;
      let requestSignal: AbortSignal | undefined;
      mockedExecuteAuthorizedAgentCommand.mockImplementationOnce(async ({ signal }) => {
        requestSignal = signal;
        vi.mocked(response.once).mock.calls[0]![1]();
        throw serviceUnavailable("private-failure");
      });
      await proxyCommandToAgent({} as never, response, next);
      expect(requestSignal?.aborted).toBe(true);
      expect(info).toHaveBeenCalledExactlyOnceWith(
        "agent_command_failure",
        expect.objectContaining({
          channel: "rest",
          reason: "client_aborted",
          aborted: true,
          method: "sql.execute",
          httpRef: expect.any(String),
          actorRef: expect.any(String),
          agentRef: expect.any(String),
          rpcRef: expect.any(String),
        }),
      );
      expect(JSON.stringify(info.mock.calls)).not.toContain("private");
      expect(response.status).not.toHaveBeenCalled();
      expect(response.json).not.toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
    });

    it("should preserve the notification error without a second unredacted middleware log", async () => {
      vi.spyOn(logger, "isLevelEnabled").mockReturnValue(true);
      const log = vi.spyOn(logger, "error").mockImplementation(() => undefined);
      const command = { jsonrpc: "2.0", method: "rpc.discover", id: null } as const;
      const response = {
        locals: {
          requestId: "private-request",
          authUser: { sub: "private-user", role: "user" },
          validated: { body: { agentId: "private-agent", command } },
        },
        once: vi.fn(),
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
      } as unknown as Response;
      mockedExecuteAuthorizedAgentCommand.mockRejectedValueOnce(
        new AgentDisconnectedBeforeDispatchError("private-agent", command, "no_route"),
      );
      const next = vi.fn();
      await proxyCommandToAgent({} as never, response, next);
      errorMiddleware(
        next.mock.calls[0]![0],
        { path: "/api/v1/agents/commands", method: "POST" } as never,
        response,
        vi.fn(),
      );
      expect(response.status).toHaveBeenCalledWith(503);
      expect(log).toHaveBeenCalledExactlyOnceWith(
        "agent_command_failure",
        expect.objectContaining({
          reason: "no_route",
          status: 503,
        }),
      );
      expect(JSON.stringify(log.mock.calls)).not.toContain("private");
    });

    it("should delegate dispatch to restAgentBridgeService", async () => {
      const dispatch = vi.fn();
      mockGetDispatchCommand.mockReturnValue(dispatch);
      mockedExecuteAuthorizedAgentCommand.mockResolvedValue({
        requestId: "req-1",
        response: { ok: true },
      });

      const response = {
        locals: {
          authUser: { sub: "user-1", role: "user" },
          validated: {
            body: {
              agentId: "agent-a",
              command: { jsonrpc: "2.0", method: "ping", id: "1" },
            },
          },
        },
        writableEnded: false,
        on: vi.fn(),
        off: vi.fn(),
        once: vi.fn(),
        setHeader: vi.fn(),
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
      } as unknown as Response;

      await proxyCommandToAgent({} as never, response, vi.fn());

      expect(mockGetDispatchCommand).toHaveBeenCalledOnce();
      expect(mockedExecuteAuthorizedAgentCommand).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: "agent-a",
        }),
        expect.anything(),
        dispatch,
        expect.any(Function),
      );
      expect(response.status).toHaveBeenCalledWith(200);
    });

    describe("requestServerTimings opt-in", () => {
      const buildResponseDouble = (): Response => {
        return {
          locals: {
            authUser: { sub: "user-1", role: "user" },
            validated: {
              body: {
                agentId: "agent-a",
                command: { jsonrpc: "2.0", method: "ping", id: "1" },
                requestServerTimings: true,
              },
            },
          },
          writableEnded: false,
          on: vi.fn(),
          off: vi.fn(),
          once: vi.fn(),
          setHeader: vi.fn(),
          status: vi.fn().mockReturnThis(),
          json: vi.fn(),
        } as unknown as Response;
      };

      it("includes serverTimings on the REST success response when consumer opted in", async () => {
        const dispatch = vi.fn();
        mockGetDispatchCommand.mockReturnValue(dispatch);
        mockedExecuteAuthorizedAgentCommand.mockResolvedValue({
          requestId: "req-1",
          response: { ok: true },
        });

        const response = buildResponseDouble();
        await proxyCommandToAgent({} as never, response, vi.fn());

        const lastJsonCall = vi.mocked(response.json).mock.calls.at(-1)?.[0] as
          Record<string, unknown> | undefined;
        expect(lastJsonCall).toBeDefined();
        expect(lastJsonCall).toMatchObject({
          mode: "bridge",
          requestId: "req-1",
          response: { ok: true },
          serverTimings: {
            schemaVersion: 1,
            phasesMs: expect.any(Object),
          },
        });
      });

      it("does not include serverTimings on the REST success response when consumer opted out", async () => {
        const dispatch = vi.fn();
        mockGetDispatchCommand.mockReturnValue(dispatch);
        mockedExecuteAuthorizedAgentCommand.mockResolvedValue({
          requestId: "req-1",
          response: { ok: true },
        });

        const response = {
          locals: {
            authUser: { sub: "user-1", role: "user" },
            validated: {
              body: {
                agentId: "agent-a",
                command: { jsonrpc: "2.0", method: "ping", id: "1" },
              },
            },
          },
          writableEnded: false,
          on: vi.fn(),
          off: vi.fn(),
          once: vi.fn(),
          setHeader: vi.fn(),
          status: vi.fn().mockReturnThis(),
          json: vi.fn(),
        } as unknown as Response;
        await proxyCommandToAgent({} as never, response, vi.fn());

        const lastJsonCall = vi.mocked(response.json).mock.calls.at(-1)?.[0] as
          Record<string, unknown> | undefined;
        expect(lastJsonCall).toBeDefined();
        expect(lastJsonCall).not.toHaveProperty("serverTimings");
      });
    });
  });
});
