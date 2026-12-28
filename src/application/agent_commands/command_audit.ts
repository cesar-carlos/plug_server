import { z } from "zod";
import { bridgeParityMethods } from "../../shared/constants/agent_bridge_parity";
import type { CommandChannel, CommandOutcome } from "../../shared/constants/command_audit";
import { AgentDisconnectedBeforeDispatchError } from "../../shared/errors/agent_disconnected_before_dispatch.error";
import { AppError } from "../../shared/errors/app_error";
import { commandOutcomeUnknown } from "../../shared/errors/uncertain_delivery";
import { logger } from "../../shared/utils/logger";
import { isRecord } from "../../shared/utils/rpc_types";
import { AGENT_MAX_BATCH_SIZE_LIMIT } from "../../shared/validators/agent_command";
import {
  recordSocketAuditEvent,
  recordSocketAuditEvents,
  type SocketAuditEventInput,
} from "../services/socket_audit.service";
import type { ExecuteAgentCommandResult } from "./execute_agent_command";

const methods = new Set<string>(bridgeParityMethods);
const pattern = z.regexes.uuid();
const uuid = (id: unknown): string | undefined =>
  typeof id === "string" && id.length === 36 && pattern.test(id) ? id : undefined;

interface Context {
  readonly channel: CommandChannel;
  readonly actor: unknown;
  readonly traceId?: unknown;
  readonly agentId: unknown;
  readonly command: unknown;
}

type Completion =
  | { readonly result: ExecuteAgentCommandResult }
  | { readonly error: unknown; readonly aborted: boolean }
  | { readonly outcome: "invalid" | "limited" };

const failure = (error: unknown, aborted: boolean): CommandOutcome => {
  if (
    error instanceof AppError &&
    (error.details === commandOutcomeUnknown ||
      error.code === "SQL_OPERATION_OUTCOME_UNKNOWN" ||
      error.code === "ACTION_OUTCOME_UNKNOWN")
  )
    return "unknown";
  if (aborted) return "aborted";
  if (error instanceof AgentDisconnectedBeforeDispatchError) return "offline";
  if (error instanceof AppError) {
    if (error.statusCode === 429) return "limited";
    if (error.statusCode === 400) return "invalid";
    if (error.statusCode >= 401 && error.statusCode < 500) return "denied";
  }
  return "failed";
};

const classify = (item: unknown): CommandOutcome => {
  if (!isRecord(item)) return "failed";
  if (isRecord(item.error)) return "rpc_error";
  if (item.success !== true) return "failed";
  return isRecord(item.result) && typeof item.result.stream_id === "string" ? "stream" : "success";
};

const failed = (): void => logger.warn("command_audit_enqueue_failed");

// Never pass command bodies, free-form IDs, response data or error messages to the queue.
export const auditCommand = (context: Context, completion: Completion): void => {
  try {
    const { command, channel, actor } = context;
    const batch = Array.isArray(command);
    const result = "result" in completion ? completion.result : undefined;
    const response =
      result && "response" in result && isRecord(result.response) ? result.response : undefined;
    const outcome =
      "outcome" in completion
        ? completion.outcome
        : "error" in completion
          ? failure(completion.error, completion.aborted)
          : result && "notification" in result
            ? "notification"
            : undefined;
    const traceId = uuid(context.traceId) ?? (batch ? uuid(result?.requestId) : undefined);
    const agentId = uuid(context.agentId);
    const actorUserId = isRecord(actor) ? uuid(actor.sub) : undefined;
    const actorRole =
      isRecord(actor) && (actor.principal_type === "client" || actor.role === "client")
        ? "client"
        : "user";

    const row = (input: unknown, item: unknown): SocketAuditEventInput => {
      const id = isRecord(input) ? input.id : undefined;
      const method =
        isRecord(input) && typeof input.method === "string" && methods.has(input.method)
          ? input.method
          : undefined;
      const status = outcome ?? (batch && id === null ? "notification" : classify(item));
      const code = isRecord(item) && isRecord(item.error) ? item.error.code : undefined;
      const rpcCode =
        typeof code === "number" && Number.isInteger(code) && code >= -32768 && code <= -32000
          ? code
          : undefined;
      const requestId = uuid(id) ?? (!batch ? uuid(result?.requestId) : undefined) ?? traceId;
      return {
        eventType: `${channel}.${status}`,
        direction: "control",
        actorRole,
        ...(agentId && { agentId }),
        ...(actorUserId && { actorUserId }),
        ...(requestId && { requestId }),
        ...(traceId && { traceId }),
        payload: { ...(method && { method }), ...(rpcCode !== undefined && { rpcCode }) },
      };
    };

    if (!batch || command.length === 0 || command.length > AGENT_MAX_BATCH_SIZE_LIMIT) {
      void recordSocketAuditEvent(row(command, response?.item)).catch(failed);
      return;
    }
    // Batch replies may be reordered. Never attribute another command's result by position.
    const byId = new Map<unknown, unknown>();
    const replies = Array.isArray(response?.items) ? response.items : [response?.item];
    for (const item of replies) {
      if (isRecord(item)) byId.set(item.id, byId.has(item.id) ? undefined : item);
    }
    void recordSocketAuditEvents(
      command.map((entry: unknown) => row(entry, isRecord(entry) ? byId.get(entry.id) : undefined)),
    ).catch(failed);
  } catch {
    failed();
  }
};

export const auditRejectedCommand = (
  channel: CommandChannel,
  actor: unknown,
  body: unknown,
  outcome: "invalid" | "limited",
  traceId?: unknown,
): void => {
  const input = isRecord(body) ? body : {};
  auditCommand(
    { channel, actor, traceId, command: input.command, agentId: input.agentId },
    { outcome },
  );
};
