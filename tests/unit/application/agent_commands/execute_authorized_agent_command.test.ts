import { describe, expect, it, vi } from "vitest";
import { executeAuthorizedAgentCommand } from "../../../../src/application/agent_commands/execute_authorized_agent_command";
import { AgentRouteMissingError } from "../../../../src/shared/errors/agent_disconnected_before_dispatch.error";
import { AppError } from "../../../../src/shared/errors/app_error";
import {
  agentAccessDenied,
  notFound,
  serviceUnavailable,
} from "../../../../src/shared/errors/http_errors";
import { err, ok } from "../../../../src/shared/errors/result";

const input = {
  principal: { type: "client", id: "client" },
  agentId: "fixture",
  command: { jsonrpc: "2.0", method: "rpc.discover", id: "request" },
} as const;

describe("authorized command routing", () => {
  it.each([
    notFound("Agent fixture"),
    new AgentRouteMissingError("different-target"),
    serviceUnavailable("Owner did not reply"),
    new AppError("Reconcile", { code: "SQL_OPERATION_OUTCOME_UNKNOWN", statusCode: 503 }),
    new AppError("Reconcile", { code: "ACTION_OUTCOME_UNKNOWN", statusCode: 503 }),
  ])(
    "should keep a peer error or ambiguous delivery intact without replay (case %#)",
    async (error) => {
      const dispatch = vi.fn().mockRejectedValue(error);
      const access = {
        assertPrincipalAccess: vi
          .fn()
          .mockResolvedValue(ok({ agentId: input.agentId, status: "active" })),
      };
      await expect(executeAuthorizedAgentCommand(input, access, dispatch, vi.fn())).rejects.toBe(
        error,
      );
      expect(dispatch).toHaveBeenCalledOnce();
    },
  );

  it("should recheck access before resolving the same offline target again", async () => {
    const denied = agentAccessDenied(input.agentId);
    const access = {
      assertPrincipalAccess: vi
        .fn()
        .mockResolvedValueOnce(ok({ agentId: input.agentId, status: "active" }))
        .mockResolvedValueOnce(err(denied)),
    };
    const dispatch = vi.fn().mockRejectedValue(new AgentRouteMissingError(input.agentId));
    await expect(
      executeAuthorizedAgentCommand(input, access, dispatch, vi.fn()),
    ).rejects.toMatchObject({
      name: "AgentDisconnectedBeforeDispatchError",
      reason: "no_route",
      command: input.command,
    });
    await expect(executeAuthorizedAgentCommand(input, access, dispatch, vi.fn())).rejects.toBe(
      denied,
    );
    expect(access.assertPrincipalAccess).toHaveBeenCalledTimes(2);
    expect(dispatch).toHaveBeenCalledOnce();
  });
});
