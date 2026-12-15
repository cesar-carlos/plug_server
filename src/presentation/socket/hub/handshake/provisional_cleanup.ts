import type { SessionLease } from "../../../../domain/repositories/agent_installation.repository.interface";
import { container } from "../../../../shared/di/container";
import { logger } from "../../../../shared/utils/logger";
import { hasPendingRelayForAgent } from "../registries/relay_request_registry";
import { hasPendingRestForAgent } from "../registries/rest_pending_requests";
import {
  getRestAgentDispatchInflight,
  getRestAgentDispatchQueueDepth,
} from "../relay/rest_agent_dispatch_queue";
import {
  getRelayAgentDispatchInflight,
  getRelayAgentDispatchQueueDepth,
} from "../relay/relay_agent_dispatch_queue";

const busy = (id: string): boolean =>
  Boolean(
    getRestAgentDispatchInflight(id) ||
    getRestAgentDispatchQueueDepth(id) ||
    getRelayAgentDispatchInflight(id) ||
    getRelayAgentDispatchQueueDepth(id) ||
    hasPendingRestForAgent(id) ||
    hasPendingRelayForAgent(id),
  );

export const scheduleProvisionalCleanup = (session: SessionLease): void => {
  void container.agentInstallationService
    .cleanup(session, busy)
    .then((id) => {
      if (id) container.invalidateRetiredAgent(id);
    })
    .catch(() => logger.warn("agent_provisional_cleanup_failed", { agentId: session.agentId }));
};
