import { ClientAgentAccessRequest } from "../../domain/entities/client_agent_access_request.entity";
import { ManagementNotificationIntent } from "../../domain/entities/management_grant.entity";
import type {
  ClientAgentAccessApproveTxnInput,
  ClientAgentAccessRejectTxnInput,
  ClientAgentAccessRevokeTxnInput,
  IClientAgentAccessApprovalTxn,
} from "../../domain/ports/client_agent_access_approval_txn.port";
import type { IManagementNotificationIntentRepository } from "../../domain/repositories/management_grant.repository.interface";
import type { InMemoryClientAgentAccessApprovalTokenRepository } from "../repositories/in_memory_client_agent_access_approval_token.repository";
import type { InMemoryClientAgentAccessRepository } from "../repositories/in_memory_client_agent_access.repository";
import type { InMemoryClientAgentAccessRequestRepository } from "../repositories/in_memory_client_agent_access_request.repository";

const matchesRoundGuard = (
  existing: ClientAgentAccessRequest,
  guard: { readonly expectedRevision?: number; readonly roundId?: string },
): boolean => {
  if (guard.expectedRevision !== undefined && existing.revision !== guard.expectedRevision) {
    return false;
  }
  if (guard.roundId !== undefined && existing.roundId !== guard.roundId) {
    return false;
  }
  return true;
};

/**
 * Best-effort atomicity for unit tests (single-threaded); production uses
 * {@link PrismaClientAgentAccessApprovalTxn}.
 */
export class InMemoryClientAgentAccessApprovalTxn implements IClientAgentAccessApprovalTxn {
  constructor(
    private readonly requestRepository: InMemoryClientAgentAccessRequestRepository,
    private readonly accessRepository: InMemoryClientAgentAccessRepository,
    private readonly tokenRepository: InMemoryClientAgentAccessApprovalTokenRepository,
    private readonly notificationIntentRepository?: IManagementNotificationIntentRepository,
  ) {}

  async approvePendingAndGrantAccess(input: ClientAgentAccessApproveTxnInput): Promise<boolean> {
    const existing = await this.requestRepository.findById(input.requestId);
    if (!existing || existing.status !== "pending" || !matchesRoundGuard(existing, input)) {
      return false;
    }

    await this.requestRepository.save(
      new ClientAgentAccessRequest({
        id: existing.id,
        clientId: existing.clientId,
        agentId: existing.agentId,
        status: "approved",
        requestedAt: existing.requestedAt,
        decidedAt: input.approvedAt,
        retryCount: existing.retryCount,
        revision: existing.revision,
        roundId: existing.roundId,
        publicRef: existing.publicRef,
        createdAt: existing.createdAt,
        updatedAt: new Date(),
      }),
    );
    await this.accessRepository.addAccess(input.clientId, input.agentId, input.approvedAt);
    await this.consumeToken(input.requestId, existing.roundId, input.consumeTokenId);
    await this.saveIntent(input.notificationTransitionKey, existing, "approved");
    return true;
  }

  async revokeAccess(input: ClientAgentAccessRevokeTxnInput): Promise<boolean> {
    const hadAccess = await this.accessRepository.hasAccess(input.clientId, input.agentId);
    if (
      input.expectedApprovedAt &&
      (
        await this.accessRepository.findByClientAndAgent(input.clientId, input.agentId)
      )?.approvedAt.getTime() !== input.expectedApprovedAt.getTime()
    )
      return false;
    await this.accessRepository.removeAccess(input.clientId, input.agentId);
    const request = await this.requestRepository.findByClientAndAgent(
      input.clientId,
      input.agentId,
    );
    if (request?.status === "approved" && matchesRoundGuard(request, input)) {
      await this.requestRepository.setStatus(request.id, "revoked", { reason: input.reason });
      await this.saveIntent(input.notificationTransitionKey, request, "revoked");
    }
    return hadAccess;
  }

  async rejectPendingAndConsumeToken(input: ClientAgentAccessRejectTxnInput): Promise<boolean> {
    const existing = await this.requestRepository.findById(input.requestId);
    if (!existing || existing.status !== "pending" || !matchesRoundGuard(existing, input)) {
      return false;
    }

    await this.requestRepository.setStatus(input.requestId, "rejected", {
      decidedAt: input.decidedAt,
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
    });
    await this.consumeToken(input.requestId, existing.roundId, input.consumeTokenId);
    await this.saveIntent(input.notificationTransitionKey, existing, "rejected");
    return true;
  }

  private async consumeToken(
    requestId: string,
    roundId: string,
    consumeTokenId: string | undefined,
  ): Promise<void> {
    if (consumeTokenId !== undefined) {
      await this.tokenRepository.deleteById(consumeTokenId);
      return;
    }
    await this.tokenRepository.deleteByRequestRound(requestId, roundId);
  }

  private async saveIntent(
    transitionKey: string | undefined,
    request: ClientAgentAccessRequest,
    toStatus: string,
  ): Promise<void> {
    if (transitionKey === undefined || this.notificationIntentRepository === undefined) {
      return;
    }
    await this.notificationIntentRepository.save(
      new ManagementNotificationIntent({
        id: crypto.randomUUID(),
        transitionKey,
        requestId: request.id,
        roundId: request.roundId,
        fromStatus: request.status,
        toStatus,
        createdAt: new Date(),
      }),
    );
  }
}
