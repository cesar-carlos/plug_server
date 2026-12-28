import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import {
  auditCommand,
  auditRejectedCommand,
} from "../../../../src/application/agent_commands/command_audit";
import { AgentResponseInterruptedError } from "../../../../src/shared/errors/agent_disconnected_before_dispatch.error";
import { AppError } from "../../../../src/shared/errors/app_error";
import {
  recordSocketAuditEvent,
  recordSocketAuditEvents,
} from "../../../../src/application/services/socket_audit.service";

vi.mock("../../../../src/application/services/socket_audit.service", () => ({
  recordSocketAuditEvent: vi.fn(async () => undefined),
  recordSocketAuditEvents: vi.fn(async () => undefined),
}));

const actor = { sub: randomUUID(), principal_type: "client", email: "private" };
const base = { channel: "agents:command" as const, actor, agentId: randomUUID() };
const command = {
  id: randomUUID(),
  method: "sql.execute",
  params: { sql: "private", client_token: "private" },
};
beforeEach(() => {
  vi.clearAllMocks();
});

it("should correlate out-of-order replies, notifications and missing items individually", () => {
  const second = { ...command, id: randomUUID() };
  const third = { ...command, id: randomUUID() };
  const batch = [command, second, { ...command, id: null }, third];
  const requestId = randomUUID();
  auditCommand(
    { ...base, command: batch },
    {
      result: {
        requestId,
        response: {
          type: "batch",
          items: [
            {
              id: second.id,
              success: false,
              error: { code: -32000, message: "private", data: "private" },
            },
            { id: command.id, success: true, result: { rows: ["private"] } },
          ],
        },
      },
    },
  );
  const rows = vi.mocked(recordSocketAuditEvents).mock.calls[0]?.[0];
  expect(rows).toMatchObject([
    {
      requestId: command.id,
      traceId: requestId,
      eventType: "agents:command.success",
      actorUserId: actor.sub,
      actorRole: "client",
    },
    {
      requestId: second.id,
      eventType: "agents:command.rpc_error",
      payload: { method: "sql.execute", rpcCode: -32000 },
    },
    { eventType: "agents:command.notification" },
    { requestId: third.id, eventType: "agents:command.failed" },
  ]);
  expect(JSON.stringify(rows)).not.toContain("private");
  expect(recordSocketAuditEvent).not.toHaveBeenCalled();
});

it("should omit free-form IDs, credentials, arbitrary methods and messages even on validation errors", () => {
  auditRejectedCommand(
    "rest:command",
    { sub: "private" },
    { agentId: "private", command: { ...command, method: "private", id: "private" } },
    "invalid",
    "private",
  );
  expect(recordSocketAuditEvent).toHaveBeenCalledWith({
    eventType: "rest:command.invalid",
    direction: "control",
    actorRole: "user",
    payload: {},
  });
});

it.each([
  [new AgentResponseInterruptedError(), false, "unknown"],
  [new AppError("private", { statusCode: 403 }), false, "denied"],
  [new AppError("private", { statusCode: 429 }), false, "limited"],
  [new Error("private"), true, "aborted"],
  [new Error("private"), false, "failed"],
] as const)(
  "should classify failure without storing the exception (%s)",
  (error, aborted, status) => {
    auditCommand({ ...base, command }, { error, aborted });
    expect(recordSocketAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "agents:command." + status, requestId: command.id }),
    );
    expect(JSON.stringify(vi.mocked(recordSocketAuditEvent).mock.calls)).not.toContain("private");
  },
);

it("should not wait for an unresolved writer or propagate an audit failure", () => {
  vi.mocked(recordSocketAuditEvent)
    .mockReturnValueOnce(new Promise(() => {}))
    .mockRejectedValueOnce(new Error("private"));
  for (const outcome of ["invalid", "limited"] as const)
    expect(auditCommand({ ...base, command }, { outcome })).toBeUndefined();
  expect(recordSocketAuditEvent).toHaveBeenCalledTimes(2);
});
