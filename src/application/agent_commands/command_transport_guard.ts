import { requiresSingleResponse, type BridgeCommand } from "../../shared/validators/agent_command";
import { assertActionIoTransport } from "./action_io_transport_guard";
import { requiresActionIoDeadline } from "./action_io_deadline";
import {
  assertSqlOperationTransport,
  requiresLiveSqlCapability,
} from "./sql_operation_transport_guard";

import {
  capabilityReason,
  capabilityUnavailable,
} from "../../shared/errors/capability_unavailable";
import { AppError } from "../../shared/errors/app_error";
import { isRecord } from "../../shared/utils/rpc_types";

export const requiresLiveCommandCapability = (command: BridgeCommand): boolean =>
  requiresLiveSqlCapability(command) ||
  requiresActionIoDeadline(command) ||
  (Array.isArray(command) ? command : [command]).some(requiresSingleResponse);

export const assertCommandTransport = (
  command: BridgeCommand,
  capabilities: Record<string, unknown> | null,
): void => {
  for (const item of Array.isArray(command) ? command : [command]) {
    if (!requiresSingleResponse(item)) continue;
    if (Array.isArray(command) || item.id == null) {
      throw new AppError("Protected requests must be sent individually with an identifier.", {
        statusCode: 400,
        code: "PROTECTED_REQUEST_INVALID",
        details: { retryable: false, effects_possible: false },
      });
    }
    if (item.method === "agent.action.run" || item.method === "agent.action.validateRun") {
      const guard = isRecord(capabilities?.extensions)
        ? capabilities.extensions.actionDefinitionGuard
        : undefined;
      if (guard !== 1)
        throw capabilityUnavailable("actionDefinitionGuard v1", capabilityReason(guard));
    }
  }
  assertSqlOperationTransport(command, capabilities);
  assertActionIoTransport(command, capabilities);
};
