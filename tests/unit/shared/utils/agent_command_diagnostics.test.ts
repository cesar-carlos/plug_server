import { afterEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../../../src/shared/errors/app_error";
import {
  agentAccessDenied,
  agentInactive,
  agentNotFound,
  serviceUnavailable,
} from "../../../../src/shared/errors/http_errors";
import {
  AgentDisconnectedBeforeDispatchError,
  AgentResponseInterruptedError,
} from "../../../../src/shared/errors/agent_disconnected_before_dispatch.error";
import {
  commandLogRef,
  logAgentCommandFailure,
} from "../../../../src/shared/utils/agent_command_diagnostics";
import { logger } from "../../../../src/shared/utils/logger";

const command = {
  jsonrpc: "2.0",
  method: "sql.execute",
  id: "secret-id",
  params: { sql: "secret-query", client_token: "secret-token" },
  meta: { trace_id: "secret-trace" },
} as const;

describe("agent command diagnostics", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [agentNotFound("secret-id"), "catalog_missing", 404],
    [agentInactive("secret-id"), "agent_inactive", 403],
    [agentAccessDenied("secret-id"), "access_denied", 403],
    [new AgentDisconnectedBeforeDispatchError("secret-id", command, "no_route"), "no_route", 200],
    [new AgentDisconnectedBeforeDispatchError("secret-id", command), "disconnected", 200],
    [new AgentResponseInterruptedError(), "agent_disconnected_in_flight", 503],
    [serviceUnavailable("secret-message"), "service_unavailable", 503],
    [new Error("secret-message"), "command_failed", 500],
  ] as const)("should safely classify %s as %s", (error, reason, status) => {
    vi.spyOn(logger, "isLevelEnabled").mockReturnValue(true);
    const log = vi
      .spyOn(logger, status >= 500 ? "error" : "info")
      .mockImplementation(() => undefined);
    logAgentCommandFailure({
      error,
      channel: "consumer_socket",
      command,
      elapsedMs: 8,
      aborted: false,
      agentId: "secret-id",
      actorId: "secret-id",
    });
    expect(log).toHaveBeenCalledExactlyOnceWith(
      "agent_command_failure",
      expect.objectContaining({
        status,
        reason,
        agentRef: commandLogRef("agent", "secret-id"),
        method: "sql.execute",
      }),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
  });

  it("should keep an uncertain delivery visible even after the caller leaves", () => {
    vi.spyOn(logger, "isLevelEnabled").mockReturnValue(true);
    const log = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const error = new AppError("secret", {
      code: "SQL_OPERATION_OUTCOME_UNKNOWN",
      statusCode: 503,
    });
    logAgentCommandFailure({
      error,
      channel: "rest",
      command: [command],
      elapsedMs: 8,
      aborted: true,
      agentId: "secret",
      actorId: "secret",
    });
    expect(log).toHaveBeenCalledWith(
      "agent_command_failure",
      expect.objectContaining({
        method: "batch",
        reason: "delivery_uncertain",
        aborted: true,
        status: undefined,
      }),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
  });

  it("should correlate only references of the same kind", () => {
    const agent = commandLogRef("agent", "id");
    expect(agent).toMatch(/^[0-9a-f]{24}$/);
    expect(commandLogRef("agent", "id")).toBe(agent);
    expect(commandLogRef("actor", "id")).not.toBe(agent);
    expect(commandLogRef("agent", "other")).not.toBe(agent);
  });
});
