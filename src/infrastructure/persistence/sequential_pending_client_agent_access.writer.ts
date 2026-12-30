import { matchesAccessSnapshot } from "../../domain/ports/pending_client_agent_access_writer.port";
import { conflict } from "../../shared/errors/http_errors";
import { ClientAgentAccessRequest } from "../../domain/entities/client_agent_access_request.entity";
import type {
  IPendingClientAgentAccessWriter,
  PendingClientAgentAccessWriteItem,
} from "../../domain/ports/pending_client_agent_access_writer.port";
import type { IManagementAttemptRepository } from "../../domain/repositories/management_attempt.repository.interface";
import type { IManagementNotificationIntentRepository } from "../../domain/repositories/management_grant.repository.interface";
import type { IClientAgentAccessApprovalTokenRepository } from "../../domain/repositories/client_agent_access_approval_token.repository.interface";
import type { IClientAgentAccessRequestRepository } from "../../domain/repositories/client_agent_access_request.repository.interface";

export class SequentialPendingClientAgentAccessWriter implements IPendingClientAgentAccessWriter {
  private readonly activePairs = new Set<string>();
  constructor(
    private readonly clientAgentAccessRequestRepository: IClientAgentAccessRequestRepository,
    private readonly approvalTokenRepository: IClientAgentAccessApprovalTokenRepository,
    private readonly attemptRepository?: IManagementAttemptRepository,
    private readonly notificationIntentRepository?: IManagementNotificationIntentRepository,
  ) {}

  async writePendingRequests(
    items: ReadonlyArray<PendingClientAgentAccessWriteItem>,
  ): Promise<void> {
    const keys = items
      .filter((item) => item.delegated || item.expectedPrior !== undefined)
      .map(({ request }) => request.clientId + ":" + request.agentId);
    if (keys.some((key) => this.activePairs.has(key))) throw conflict("Access request unavailable");
    for (const key of keys) this.activePairs.add(key);
    try {
      await this.persist(items);
    } finally {
      for (const key of keys) this.activePairs.delete(key);
    }
  }
  private async persist(items: ReadonlyArray<PendingClientAgentAccessWriteItem>): Promise<void> {
    const ordered = [...items].sort((left, right) => {
      const client = left.request.clientId.localeCompare(right.request.clientId);
      if (client !== 0) {
        return client;
      }
      return left.request.agentId.localeCompare(right.request.agentId);
    });
    for (const {
      request,
      token,
      attempt,
      notificationIntent,
      delegated,
      expectedPrior,
    } of ordered) {
      const existing = await this.clientAgentAccessRequestRepository.findByClientAndAgent(
        request.clientId,
        request.agentId,
      );
      if (
        (delegated && !matchesAccessSnapshot(delegated.prior, existing)) ||
        (expectedPrior !== undefined && !matchesAccessSnapshot(expectedPrior, existing))
      )
        throw conflict("Access request unavailable");
      // Keep the first id for the (clientId, agentId) pair under concurrent creates.
      const persisted =
        existing !== null && existing.id !== request.id
          ? new ClientAgentAccessRequest({
              ...request,
              id: existing.id,
              createdAt: existing.createdAt,
            })
          : request;
      await this.clientAgentAccessRequestRepository.save(persisted);
      await this.approvalTokenRepository.save({
        ...token,
        requestId: persisted.id,
        roundId: token.roundId || persisted.roundId,
      });
      if (attempt !== undefined && this.attemptRepository !== undefined) {
        await this.attemptRepository.save(attempt);
      }
      if (notificationIntent !== undefined && this.notificationIntentRepository !== undefined) {
        await this.notificationIntentRepository.save(notificationIntent);
      }
    }
  }
}
