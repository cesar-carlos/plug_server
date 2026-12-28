/**
 * Facade that enforces agent access authorization before delegating to executeAgentCommand.
 * Shared by the REST channel and the Socket legacy agents:command channel.
 * Throws AppError on authorization failure, matching the existing error-handling pattern.
 */

import type { AgentAccessPrincipal, AgentAccessService } from "../services/agent_access.service";
import type { AgentCommandBody } from "../../shared/validators/agent_command";
import {
  AgentDisconnectedBeforeDispatchError,
  AgentRouteMissingError,
} from "../../shared/errors/agent_disconnected_before_dispatch.error";
import type { BridgeLatencyTraceSession } from "../services/bridge_latency_trace_builder";
import {
  executeAgentCommand,
  type AgentCommandDispatcher,
  type ExecuteAgentCommandResult,
  type RpcResponseNormalizer,
} from "./execute_agent_command";

export interface ExecuteAuthorizedAgentCommandInput {
  readonly principal: AgentAccessPrincipal;
  readonly agentId: string;
  readonly command: AgentCommandBody["command"];
  /** Includes hub-assigned IDs, even when a batch response arrives out of order. */
  readonly onPrepared?: (command: AgentCommandBody["command"]) => void;
  readonly timeoutMs?: number;
  readonly pagination?: AgentCommandBody["pagination"];
  readonly payloadFrameCompression?: AgentCommandBody["payloadFrameCompression"];
  readonly signal?: AbortSignal;
  readonly latencyTrace?: BridgeLatencyTraceSession;
}

export const executeAuthorizedAgentCommand = async (
  input: ExecuteAuthorizedAgentCommandInput,
  agentAccessService: Pick<AgentAccessService, "assertPrincipalAccess">,
  dispatch: AgentCommandDispatcher,
  normalize: RpcResponseNormalizer,
): Promise<ExecuteAgentCommandResult> => {
  const accessResult = await agentAccessService.assertPrincipalAccess(
    input.principal,
    input.agentId,
  );
  if (!accessResult.ok) {
    throw accessResult.error;
  }

  return executeAgentCommand(
    {
      agentId: input.agentId,
      command: input.command,
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.pagination !== undefined ? { pagination: input.pagination } : {}),
      ...(input.payloadFrameCompression !== undefined
        ? { payloadFrameCompression: input.payloadFrameCompression }
        : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.latencyTrace ? { latencyTrace: input.latencyTrace } : {}),
    },
    async (prepared) => {
      input.onPrepared?.(prepared.command);
      try {
        return await dispatch(prepared);
      } catch (error) {
        // Only this call has fresh catalog authorization. Keep peer and post-send errors intact.
        if (error instanceof AgentRouteMissingError && error.agentId === prepared.agentId) {
          throw new AgentDisconnectedBeforeDispatchError(
            prepared.agentId,
            prepared.command,
            "no_route",
          );
        }
        throw error;
      }
    },
    normalize,
  );
};
