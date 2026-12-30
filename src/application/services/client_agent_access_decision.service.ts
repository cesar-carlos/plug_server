import { randomUUID } from "node:crypto";
import type { IAgentIdentityRepository } from "../../domain/repositories/agent_identity.repository.interface";
import type { IAgentRepository } from "../../domain/repositories/agent.repository.interface";
import type { IClientAgentAccessRepository } from "../../domain/repositories/client_agent_access.repository.interface";
import type { IClientAgentAccessApprovalTokenRepository } from "../../domain/repositories/client_agent_access_approval_token.repository.interface";
import type { IClientAgentAccessApprovalTxn } from "../../domain/ports/client_agent_access_approval_txn.port";
import type { IClientAgentAccessRequestRepository } from "../../domain/repositories/client_agent_access_request.repository.interface";
import type { IClientRepository } from "../../domain/repositories/client.repository.interface";
import type { IEmailSender } from "../../domain/ports/email_sender.port";
import type { ClientAgentAccessRequest } from "../../domain/entities/client_agent_access_request.entity";
import {
  agentAccessDenied,
  conflict,
  notFound,
  registrationTokenExpired,
  serviceUnavailable,
} from "../../shared/errors/http_errors";
import { type Result, err, ok } from "../../shared/errors/result";
import { isExpired } from "../../shared/utils/date";
import { logger } from "../../shared/utils/logger";
import { Prisma } from "@prisma/client";
import {
  clientAgentAccessExpiredDecisionReason,
  clientAgentAccessRevokedByOwnerDecisionReason,
} from "./client_agent_access_decision_reasons";
import {
  recordClientAgentAccessPublicDecisionFinished,
  recordClientAgentAccessPublicDecisionStarted,
  type ClientAgentAccessPublicDecision,
  type ClientAgentAccessPublicDecisionOutcome,
} from "../../shared/metrics/client_agent_access_public_decision.metrics";
import {
  grantConsumerClientAccessRooms,
  revokeConsumerClientAccessSockets,
} from "./consumer_socket_control_sink";
import {
  assertAgentEligibleForClientAccessGrant,
  assertClientEligibleForClientAccessGrant,
} from "../../domain/policies/client_agent_access_request.policy";
import { toSafeLogContext } from "../../shared/utils/safe_log_context";
import type { ClientAgentLiveProfileDeps } from "./agent_snapshot_refresher";
import {
  notifyClientAccessApproved,
  notifyClientAccessRejected,
} from "./client_agent_access_notifications";
import { loadClientsById, toRequestRecord } from "./client_agent_access_request_records";
import {
  eligibleActionsForPedido,
  pedidoEstadoFromRequest,
  resolveLegacyAccessRequestId,
  tokenMatchesCurrentRound,
} from "../../domain/management/access_cycle";
import { managementTransitionKey } from "../../domain/entities/management_grant.entity";
import type {
  H02ComprovanteV1,
  H02DecisaoV1,
  H02PedidoV1,
  H02PublicLinkViewV1,
} from "../management/h02_contract.v1";
import type {
  ClientAccessTokenDecisionOptions,
  ClientAgentAccessRequestPage,
  ClientAgentAccessReviewSummary,
  OwnerClientAccessRequestListFilter,
  OwnerManagedAgentClientPage,
  OwnerManagedAgentClientRecord,
} from "./client_agent_access_types";

/**
 * Decision flows for the (client, agent) access lifecycle. Handles both the
 * public token-based flow (`approveByToken` / `rejectByToken`, used by the
 * email-driven approval pages) and the owner-driven flow (`approveByOwner`,
 * `rejectByOwner`, `revokeAccessByOwner`).
 */
export class ClientAgentAccessDecisionService {
  constructor(
    private readonly agentRepository: IAgentRepository,
    private readonly agentIdentityRepository: IAgentIdentityRepository,
    private readonly clientRepository: IClientRepository,
    private readonly clientAgentAccessRepository: IClientAgentAccessRepository,
    private readonly clientAgentAccessRequestRepository: IClientAgentAccessRequestRepository,
    private readonly approvalTokenRepository: IClientAgentAccessApprovalTokenRepository,
    private readonly emailSender: IEmailSender,
    private readonly approvalTxn: IClientAgentAccessApprovalTxn,
    private readonly liveProfileDeps?: ClientAgentLiveProfileDeps,
    private readonly pushEnabled = false,
  ) {}

  async verifyDecisionTarget(input: {
    readonly actor: { userId: string; requestId: string } | { token: string };
    readonly expectedRevision: number;
    readonly publicRef?: string | undefined;
  }): Promise<{ userId: string; requestId: string }> {
    const actor = input.actor;
    const token =
      "token" in actor ? await this.approvalTokenRepository.findById(actor.token) : null;
    const id = "requestId" in actor ? actor.requestId : token?.requestId;
    if (!id) throw conflict("Decision target unavailable");
    const resolved = await this.resolveOwnerRequest(id, input.expectedRevision);
    if (!resolved.ok) throw resolved.error;
    const row = resolved.value;
    const owner = await this.agentIdentityRepository.findOwnerUserId(row.agentId);
    if (!owner || ("userId" in actor && actor.userId !== owner))
      throw agentAccessDenied(row.agentId);
    if (
      row.status !== "pending" ||
      (input.publicRef !== undefined && input.publicRef !== row.publicRef) ||
      (token && (token.roundId !== row.roundId || isExpired(token.expiresAt)))
    )
      throw conflict("Access round changed");
    return { userId: owner, requestId: row.id };
  }

  async getReviewSummaryByToken(tokenId: string): Promise<ClientAgentAccessReviewSummary | null> {
    const summary = await this.approvalTokenRepository.findReviewSummaryById(tokenId);
    if (summary) {
      if (summary.roundId !== summary.tokenRoundId) return null;
      return {
        clientEmail: summary.clientEmail,
        clientName: summary.clientName,
        agentId: summary.agentId,
        ...(summary.agentName !== undefined ? { agentName: summary.agentName } : {}),
        requestStatus: summary.requestStatus,
        tokenStatus: isExpired(summary.expiresAt) ? "expired" : "pending",
      };
    }

    const token = await this.approvalTokenRepository.findById(tokenId);
    if (!token) {
      return null;
    }

    const request = await this.clientAgentAccessRequestRepository.findById(token.requestId);
    if (!request || request.roundId !== token.roundId) {
      return null;
    }

    const client = await this.clientRepository.findById(request.clientId);
    if (!client) {
      return null;
    }

    const agent = await this.agentRepository.findById(request.agentId);
    return {
      clientEmail: client.email,
      clientName: `${client.name} ${client.lastName}`.trim(),
      agentId: request.agentId,
      ...(agent?.name !== undefined ? { agentName: agent.name } : {}),
      requestStatus: request.status,
      tokenStatus: isExpired(token.expiresAt) ? "expired" : "pending",
    };
  }

  async approveByToken(
    tokenId: string,
    options?: ClientAccessTokenDecisionOptions,
  ): Promise<Result<{ clientEmail: string; agentId: string }>> {
    const startedAtMs = Date.now();
    const baseLog = {
      requestId: options?.requestId,
      tokenPrefix: this.tokenPrefix(tokenId),
      decision: "approve",
    };
    recordClientAgentAccessPublicDecisionStarted("approve");
    this.logClientAccessDecision("client_access_token_decision_started", {
      ...baseLog,
      tokenStatus: "lookup",
    });
    try {
      const token = await this.approvalTokenRepository.findById(tokenId);
      if (!token) {
        this.recordPublicDecisionOutcome("approve", "invalid_token", startedAtMs);
        this.logClientAccessDecision("client_access_token_decision_finished", {
          ...baseLog,
          tokenStatus: "missing",
          result: "invalid_token",
        });
        return err(notFound("Approval link is invalid or was already used"));
      }
      const request = await this.clientAgentAccessRequestRepository.findById(token.requestId);
      if (!request) {
        await this.approvalTokenRepository.deleteById(tokenId);
        this.recordPublicDecisionOutcome("approve", "request_missing", startedAtMs);
        this.logClientAccessDecision("client_access_token_decision_finished", {
          ...baseLog,
          accessRequestId: token.requestId,
          tokenStatus: "orphaned",
          result: "request_missing",
        });
        return err(notFound("Access request"));
      }
      if (!tokenMatchesCurrentRound(token.roundId, request.roundId)) {
        this.recordPublicDecisionOutcome("approve", "already_processed", startedAtMs);
        this.logClientAccessDecision("client_access_token_decision_finished", {
          ...baseLog,
          accessRequestId: request.id,
          clientId: request.clientId,
          agentId: request.agentId,
          requestStatus: request.status,
          tokenStatus: "superseded",
          result: "round_mismatch",
        });
        return err(conflict("Access request round does not match this approval link"));
      }
      if (isExpired(token.expiresAt)) {
        if (request.status === "pending") {
          await this.clientAgentAccessRequestRepository.setStatus(request.id, "expired", {
            reason: clientAgentAccessExpiredDecisionReason,
          });
        }
        this.recordPublicDecisionOutcome("approve", "expired", startedAtMs);
        this.logClientAccessDecision("client_access_token_decision_finished", {
          ...baseLog,
          accessRequestId: request.id,
          clientId: request.clientId,
          agentId: request.agentId,
          requestStatus: request.status,
          tokenStatus: "expired",
          result: "expired",
        });
        return err(registrationTokenExpired("This approval link has expired"));
      }
      if (request.status !== "pending") {
        await this.approvalTokenRepository.deleteById(tokenId);
        this.recordPublicDecisionOutcome("approve", "already_processed", startedAtMs);
        this.logClientAccessDecision("client_access_token_decision_finished", {
          ...baseLog,
          accessRequestId: request.id,
          clientId: request.clientId,
          agentId: request.agentId,
          requestStatus: request.status,
          tokenStatus: "pending",
          result: "already_processed",
        });
        return err(conflict("Access request already processed"));
      }

      const client = await this.clientRepository.findById(request.clientId);
      if (!client) {
        this.recordPublicDecisionOutcome("approve", "client_missing", startedAtMs);
        this.logClientAccessDecision("client_access_token_decision_finished", {
          ...baseLog,
          accessRequestId: request.id,
          clientId: request.clientId,
          agentId: request.agentId,
          requestStatus: request.status,
          tokenStatus: "pending",
          result: "client_missing",
        });
        return err(notFound("Client"));
      }
      const eligible = assertClientEligibleForClientAccessGrant(client);
      if (!eligible.ok) {
        this.recordPublicDecisionOutcome("approve", "client_ineligible", startedAtMs);
        this.logClientAccessDecision("client_access_token_decision_finished", {
          ...baseLog,
          accessRequestId: request.id,
          clientId: request.clientId,
          agentId: request.agentId,
          requestStatus: request.status,
          tokenStatus: "pending",
          result: "client_ineligible",
          errorCode: eligible.error.code,
        });
        return eligible;
      }

      const agent = await this.agentRepository.findById(request.agentId);
      if (!agent) {
        this.recordPublicDecisionOutcome("approve", "agent_missing", startedAtMs);
        this.logClientAccessDecision("client_access_token_decision_finished", {
          ...baseLog,
          accessRequestId: request.id,
          clientId: request.clientId,
          agentId: request.agentId,
          requestStatus: request.status,
          tokenStatus: "pending",
          result: "agent_missing",
        });
        return err(notFound(`Agent ${request.agentId}`));
      }
      const agentEligible = assertAgentEligibleForClientAccessGrant(agent);
      if (!agentEligible.ok) {
        this.recordPublicDecisionOutcome("approve", "agent_ineligible", startedAtMs);
        this.logClientAccessDecision("client_access_token_decision_finished", {
          ...baseLog,
          accessRequestId: request.id,
          clientId: request.clientId,
          agentId: request.agentId,
          requestStatus: request.status,
          tokenStatus: "pending",
          result: "agent_ineligible",
          errorCode: agentEligible.error.code,
        });
        return agentEligible;
      }

      const approvedAt = new Date();
      let granted: boolean;
      try {
        granted = await this.approvalTxn.approvePendingAndGrantAccess({
          requestId: request.id,
          clientId: request.clientId,
          agentId: request.agentId,
          approvedAt,
          expectedRevision: request.revision,
          roundId: request.roundId,
          notificationTransitionKey: managementTransitionKey(
            request.id,
            request.roundId,
            "pending",
            "approved",
          ),
          ...(this.pushEnabled
            ? { pushEventId: `approved:${request.id}:${request.requestedAt.toISOString()}` }
            : {}),
          consumeTokenId: tokenId,
        });
      } catch (error: unknown) {
        this.logAccessTxnFailure("approve_by_token", error, {
          ...baseLog,
          accessRequestId: request.id,
          clientId: request.clientId,
          agentId: request.agentId,
          requestStatus: request.status,
          tokenStatus: "pending",
        });
        this.recordPublicDecisionOutcome("approve", "service_unavailable", startedAtMs);
        return err(
          serviceUnavailable(
            "N\u00e3o foi poss\u00edvel concluir a aprova\u00e7\u00e3o. Tente novamente em instantes.",
          ),
        );
      }
      if (!granted) {
        this.recordPublicDecisionOutcome("approve", "already_processed", startedAtMs);
        this.logClientAccessDecision("client_access_token_decision_finished", {
          ...baseLog,
          accessRequestId: request.id,
          clientId: request.clientId,
          agentId: request.agentId,
          requestStatus: request.status,
          tokenStatus: "pending",
          result: "already_processed",
        });
        return err(conflict("Access request already processed"));
      }

      await this.notifyApprovedIfRoundHolds(
        request.id,
        request.roundId,
        client.email,
        request.agentId,
      );
      await grantConsumerClientAccessRooms({
        clientId: request.clientId,
        agentId: request.agentId,
      });
      this.recordPublicDecisionOutcome("approve", "approved", startedAtMs);
      this.logClientAccessDecision("client_access_token_decision_finished", {
        ...baseLog,
        accessRequestId: request.id,
        clientId: request.clientId,
        agentId: request.agentId,
        requestStatus: "approved",
        tokenStatus: "consumed",
        result: "approved",
      });
      return ok({ clientEmail: client.email, agentId: request.agentId });
    } catch (error: unknown) {
      this.logAccessTxnFailure("approve_by_token_unhandled", error, baseLog);
      this.recordPublicDecisionOutcome("approve", "service_unavailable", startedAtMs);
      return err(
        serviceUnavailable(
          "N\u00e3o foi poss\u00edvel concluir a aprova\u00e7\u00e3o. Tente novamente em instantes.",
        ),
      );
    }
  }

  async rejectByToken(
    tokenId: string,
    reason?: string,
    options?: ClientAccessTokenDecisionOptions,
  ): Promise<Result<{ clientEmail: string; agentId: string }>> {
    const startedAtMs = Date.now();
    const baseLog = {
      requestId: options?.requestId,
      tokenPrefix: this.tokenPrefix(tokenId),
      decision: "reject",
    };
    recordClientAgentAccessPublicDecisionStarted("reject");
    this.logClientAccessDecision("client_access_token_decision_started", {
      ...baseLog,
      tokenStatus: "lookup",
    });
    try {
      const token = await this.approvalTokenRepository.findById(tokenId);
      if (!token) {
        this.recordPublicDecisionOutcome("reject", "invalid_token", startedAtMs);
        this.logClientAccessDecision("client_access_token_decision_finished", {
          ...baseLog,
          tokenStatus: "missing",
          result: "invalid_token",
        });
        return err(notFound("Rejection link is invalid or was already used"));
      }
      const request = await this.clientAgentAccessRequestRepository.findById(token.requestId);
      if (!request) {
        await this.approvalTokenRepository.deleteById(tokenId);
        this.recordPublicDecisionOutcome("reject", "request_missing", startedAtMs);
        this.logClientAccessDecision("client_access_token_decision_finished", {
          ...baseLog,
          accessRequestId: token.requestId,
          tokenStatus: "orphaned",
          result: "request_missing",
        });
        return err(notFound("Access request"));
      }
      if (!tokenMatchesCurrentRound(token.roundId, request.roundId)) {
        this.recordPublicDecisionOutcome("reject", "already_processed", startedAtMs);
        this.logClientAccessDecision("client_access_token_decision_finished", {
          ...baseLog,
          accessRequestId: request.id,
          clientId: request.clientId,
          agentId: request.agentId,
          requestStatus: request.status,
          tokenStatus: "superseded",
          result: "round_mismatch",
        });
        return err(conflict("Access request round does not match this rejection link"));
      }
      if (isExpired(token.expiresAt)) {
        if (request.status === "pending") {
          await this.clientAgentAccessRequestRepository.setStatus(request.id, "expired", {
            reason: clientAgentAccessExpiredDecisionReason,
          });
        }
        this.recordPublicDecisionOutcome("reject", "expired", startedAtMs);
        this.logClientAccessDecision("client_access_token_decision_finished", {
          ...baseLog,
          accessRequestId: request.id,
          clientId: request.clientId,
          agentId: request.agentId,
          requestStatus: request.status,
          tokenStatus: "expired",
          result: "expired",
        });
        return err(registrationTokenExpired("This rejection link has expired"));
      }
      if (request.status !== "pending") {
        await this.approvalTokenRepository.deleteById(tokenId);
        this.recordPublicDecisionOutcome("reject", "already_processed", startedAtMs);
        this.logClientAccessDecision("client_access_token_decision_finished", {
          ...baseLog,
          accessRequestId: request.id,
          clientId: request.clientId,
          agentId: request.agentId,
          requestStatus: request.status,
          tokenStatus: "pending",
          result: "already_processed",
        });
        return err(conflict("Access request already processed"));
      }

      const decidedAt = new Date();
      let rejected: boolean;
      try {
        rejected = await this.approvalTxn.rejectPendingAndConsumeToken({
          requestId: request.id,
          decidedAt,
          expectedRevision: request.revision,
          roundId: request.roundId,
          notificationTransitionKey: managementTransitionKey(
            request.id,
            request.roundId,
            "pending",
            "rejected",
          ),
          ...(reason !== undefined ? { reason } : {}),
          consumeTokenId: tokenId,
        });
      } catch (error: unknown) {
        this.logAccessTxnFailure("reject_by_token", error, {
          ...baseLog,
          accessRequestId: request.id,
          clientId: request.clientId,
          agentId: request.agentId,
          requestStatus: request.status,
          tokenStatus: "pending",
        });
        this.recordPublicDecisionOutcome("reject", "service_unavailable", startedAtMs);
        return err(
          serviceUnavailable(
            "N\u00e3o foi poss\u00edvel concluir a recusa. Tente novamente em instantes.",
          ),
        );
      }
      if (!rejected) {
        await this.approvalTokenRepository.deleteById(tokenId);
        this.recordPublicDecisionOutcome("reject", "already_processed", startedAtMs);
        this.logClientAccessDecision("client_access_token_decision_finished", {
          ...baseLog,
          accessRequestId: request.id,
          clientId: request.clientId,
          agentId: request.agentId,
          requestStatus: request.status,
          tokenStatus: "pending",
          result: "already_processed",
        });
        return err(conflict("Access request already processed"));
      }

      const client = await this.clientRepository.findById(request.clientId);
      if (!client) {
        this.recordPublicDecisionOutcome("reject", "rejected_client_missing", startedAtMs);
        this.logClientAccessDecision("client_access_token_decision_finished", {
          ...baseLog,
          accessRequestId: request.id,
          clientId: request.clientId,
          agentId: request.agentId,
          requestStatus: "rejected",
          tokenStatus: "consumed",
          result: "rejected_client_missing",
        });
        return ok({ clientEmail: "", agentId: request.agentId });
      }
      await this.notifyRejectedIfRoundHolds(
        request.id,
        request.roundId,
        client.email,
        request.agentId,
        reason,
      );
      this.recordPublicDecisionOutcome("reject", "rejected", startedAtMs);
      this.logClientAccessDecision("client_access_token_decision_finished", {
        ...baseLog,
        accessRequestId: request.id,
        clientId: request.clientId,
        agentId: request.agentId,
        requestStatus: "rejected",
        tokenStatus: "consumed",
        result: "rejected",
      });
      return ok({ clientEmail: client.email, agentId: request.agentId });
    } catch (error: unknown) {
      this.logAccessTxnFailure("reject_by_token_unhandled", error, baseLog);
      this.recordPublicDecisionOutcome("reject", "service_unavailable", startedAtMs);
      return err(
        serviceUnavailable(
          "N\u00e3o foi poss\u00edvel concluir a recusa. Tente novamente em instantes.",
        ),
      );
    }
  }

  async getRequestStatusByToken(tokenId: string): Promise<Result<{ status: string }>> {
    const token = await this.approvalTokenRepository.findById(tokenId);
    if (!token) {
      return err(notFound("Access token"));
    }
    const request = await this.clientAgentAccessRequestRepository.findById(token.requestId);
    if (!request) {
      return err(notFound("Access request"));
    }
    if (!tokenMatchesCurrentRound(token.roundId, request.roundId)) {
      return ok({ status: "expired" });
    }
    if (isExpired(token.expiresAt)) {
      // Same-round expiry by consultation keeps list filters in sync. An old
      // code never expires a newer round (H058).
      if (request.status === "pending") {
        await this.clientAgentAccessRequestRepository.setStatus(request.id, "expired", {
          reason: clientAgentAccessExpiredDecisionReason,
        });
      }
      return ok({ status: "expired" });
    }
    return ok({ status: request.status });
  }

  async listRequestsByOwnerPage(
    ownerUserId: string,
    filter?: OwnerClientAccessRequestListFilter,
  ): Promise<Result<ClientAgentAccessRequestPage>> {
    const page = Math.max(1, filter?.page ?? 1);
    const pageSize = Math.max(1, Math.min(100, filter?.pageSize ?? 20));
    const result = await this.clientAgentAccessRequestRepository.listByOwnerPage(ownerUserId, {
      ...(filter?.requestId ? { requestId: filter.requestId } : {}),
      ...(filter?.status !== undefined ? { status: filter.status } : {}),
      ...(filter?.search !== undefined ? { search: filter.search } : {}),
      ...(filter?.agentId !== undefined ? { agentId: filter.agentId } : {}),
      ...(filter?.clientId !== undefined ? { clientId: filter.clientId } : {}),
      page,
      pageSize,
    });

    // Prisma may already join client identity; in-memory (and sparse adapters) may not.
    const missingClientIds = result.items
      .filter((item) => item.clientEmail === undefined)
      .map((item) => item.clientId);
    const clientsById =
      missingClientIds.length > 0
        ? await loadClientsById(this.clientRepository, missingClientIds)
        : new Map();

    return ok({
      items: result.items.map((item) => {
        const client = clientsById.get(item.clientId);
        return toRequestRecord(
          Object.assign(
            item,
            item.clientEmail === undefined && client !== undefined
              ? {
                  clientEmail: client.email,
                  clientName: `${client.name} ${client.lastName}`.trim(),
                }
              : {},
          ),
        );
      }),
      total: result.total,
      page,
      pageSize,
    });
  }

  async approveByOwner(
    ownerUserId: string,
    requestId: string,
    options?: { readonly expectedRevision?: number },
  ): Promise<Result<{ clientEmail: string; agentId: string }>> {
    const resolved = await this.resolveOwnerRequest(requestId, options?.expectedRevision);
    if (!resolved.ok) {
      return resolved;
    }
    const request = resolved.value;
    const ownerResult = await this.assertAgentOwnership(ownerUserId, request.agentId);
    if (!ownerResult.ok) {
      return ownerResult;
    }
    if (request.status !== "pending") {
      return err(conflict("Access request already processed"));
    }

    const client = await this.clientRepository.findById(request.clientId);
    if (!client) {
      return err(notFound("Client"));
    }
    const eligible = assertClientEligibleForClientAccessGrant(client);
    if (!eligible.ok) {
      return eligible;
    }

    const agent = await this.agentRepository.findById(request.agentId);
    if (!agent) {
      return err(notFound(`Agent ${request.agentId}`));
    }
    const agentEligible = assertAgentEligibleForClientAccessGrant(agent);
    if (!agentEligible.ok) {
      return agentEligible;
    }

    const approvedAt = new Date();
    let granted: boolean;
    try {
      granted = await this.approvalTxn.approvePendingAndGrantAccess({
        requestId: request.id,
        clientId: request.clientId,
        agentId: request.agentId,
        approvedAt,
        expectedRevision: request.revision,
        roundId: request.roundId,
        notificationTransitionKey: managementTransitionKey(
          request.id,
          request.roundId,
          "pending",
          "approved",
        ),
        ...(this.pushEnabled
          ? { pushEventId: `approved:${request.id}:${request.requestedAt.toISOString()}` }
          : {}),
      });
    } catch (error: unknown) {
      this.logAccessTxnFailure("approve_by_owner", error);
      return err(
        serviceUnavailable("Não foi possível concluir a aprovação. Tente novamente em instantes."),
      );
    }
    if (!granted) {
      return err(conflict("Access request already processed"));
    }

    await this.notifyApprovedIfRoundHolds(
      request.id,
      request.roundId,
      client.email,
      request.agentId,
    );
    await grantConsumerClientAccessRooms({
      clientId: request.clientId,
      agentId: request.agentId,
    });
    return ok({ clientEmail: client.email, agentId: request.agentId });
  }

  async rejectByOwner(
    ownerUserId: string,
    requestId: string,
    reason?: string,
    options?: { readonly expectedRevision?: number },
  ): Promise<Result<{ clientEmail: string; agentId: string }>> {
    const resolved = await this.resolveOwnerRequest(requestId, options?.expectedRevision);
    if (!resolved.ok) {
      return resolved;
    }
    const request = resolved.value;
    const ownerResult = await this.assertAgentOwnership(ownerUserId, request.agentId);
    if (!ownerResult.ok) {
      return ownerResult;
    }
    if (request.status !== "pending") {
      return err(conflict("Access request already processed"));
    }

    const decidedAt = new Date();
    let rejected: boolean;
    try {
      rejected = await this.approvalTxn.rejectPendingAndConsumeToken({
        requestId: request.id,
        decidedAt,
        expectedRevision: request.revision,
        roundId: request.roundId,
        notificationTransitionKey: managementTransitionKey(
          request.id,
          request.roundId,
          "pending",
          "rejected",
        ),
        ...(reason !== undefined ? { reason } : {}),
      });
    } catch (error: unknown) {
      this.logAccessTxnFailure("reject_by_owner", error);
      return err(
        serviceUnavailable("Não foi possível concluir a recusa. Tente novamente em instantes."),
      );
    }
    if (!rejected) {
      return err(conflict("Access request already processed"));
    }

    const client = await this.clientRepository.findById(request.clientId);
    if (!client) {
      logger.warn("client_access_reject_owner_missing_client", { requestId: request.id });
      return ok({ clientEmail: "", agentId: request.agentId });
    }
    await this.notifyRejectedIfRoundHolds(
      request.id,
      request.roundId,
      client.email,
      request.agentId,
      reason,
    );
    return ok({ clientEmail: client.email, agentId: request.agentId });
  }

  async listAgentClientsByOwnerPage(
    ownerUserId: string,
    agentId: string,
    filter?: {
      readonly status?: "active" | "blocked";
      readonly search?: string;
      readonly page?: number;
      readonly pageSize?: number;
    },
  ): Promise<Result<OwnerManagedAgentClientPage>> {
    const ownerResult = await this.assertAgentOwnership(ownerUserId, agentId);
    if (!ownerResult.ok) {
      return ownerResult;
    }
    const page = Math.max(1, filter?.page ?? 1);
    const pageSize = Math.max(1, filter?.pageSize ?? 20);
    if (this.clientAgentAccessRepository.listOwnerManagedClientsPageByAgentId !== undefined) {
      const result = await this.clientAgentAccessRepository.listOwnerManagedClientsPageByAgentId(
        agentId,
        filter,
      );
      return ok(result);
    }
    const accesses = await this.clientAgentAccessRepository.listByAgentId(agentId);
    const clientsById = await loadClientsById(
      this.clientRepository,
      accesses.map((access) => access.clientId),
    );
    let items: OwnerManagedAgentClientRecord[] = accesses
      .map((access) => {
        const client = clientsById.get(access.clientId);
        if (!client) {
          return null;
        }
        return {
          clientId: client.id,
          email: client.email,
          name: client.name,
          lastName: client.lastName,
          status: client.status,
          approvedAt: access.approvedAt,
        };
      })
      .filter((item): item is OwnerManagedAgentClientRecord => item !== null);

    if (filter?.status !== undefined) {
      items = items.filter((item) => item.status === filter.status);
    }
    if (filter?.search !== undefined && filter.search.trim() !== "") {
      const query = filter.search.trim().toLowerCase();
      items = items.filter(
        (item) =>
          item.clientId.toLowerCase().includes(query) ||
          item.email.toLowerCase().includes(query) ||
          item.name.toLowerCase().includes(query) ||
          item.lastName.toLowerCase().includes(query),
      );
    }

    items = items.sort(
      (left, right) =>
        left.approvedAt.getTime() - right.approvedAt.getTime() ||
        left.clientId.localeCompare(right.clientId),
    );

    const total = items.length;
    const start = (page - 1) * pageSize;
    return ok({
      items: items.slice(start, start + pageSize),
      total,
      page,
      pageSize,
    });
  }

  async revokeAccessByOwner(
    ownerUserId: string,
    agentId: string,
    clientId: string,
    expectedVersion?: string,
  ): Promise<Result<void>> {
    const ownerResult = await this.assertAgentOwnership(ownerUserId, agentId);
    if (!ownerResult.ok) {
      return ownerResult;
    }
    const client = await this.clientRepository.findById(clientId);
    if (!client) {
      return err(notFound("Client"));
    }
    const current = await this.clientAgentAccessRequestRepository.findByClientAndAgent(
      clientId,
      agentId,
    );
    const expectedApprovedAt =
      expectedVersion === undefined ? undefined : new Date(expectedVersion);
    if (
      expectedApprovedAt &&
      (!Number.isFinite(expectedApprovedAt.getTime()) ||
        expectedApprovedAt.toISOString() !== expectedVersion)
    )
      return err(conflict("Access changed"));
    let hadAccess: boolean;
    try {
      hadAccess = await this.approvalTxn.revokeAccess({
        ...(expectedApprovedAt ? { expectedApprovedAt } : {}),
        clientId,
        agentId,
        reason: clientAgentAccessRevokedByOwnerDecisionReason,
        ...(current !== null
          ? {
              requestId: current.id,
              roundId: current.roundId,
              expectedRevision: current.revision,
              notificationTransitionKey: managementTransitionKey(
                current.id,
                current.roundId,
                current.status,
                "revoked",
              ),
            }
          : {}),
        ...(this.pushEnabled ? { pushEventId: `revoked:${randomUUID()}` } : {}),
      });
    } catch (error: unknown) {
      this.logAccessTxnFailure("revoke_by_owner", error);
      return err(serviceUnavailable("Unable to revoke access. Try again shortly."));
    }
    if (expectedApprovedAt && !hadAccess) return err(conflict("Access changed"));
    this.liveProfileDeps?.onAccessRevoked?.(clientId, agentId);
    if (hadAccess) {
      await revokeConsumerClientAccessSockets({
        clientId,
        agentId,
        reason: "client_access_revoked",
      });
    }
    return ok(undefined);
  }

  async readPair(input: {
    readonly clientId: string;
    readonly agentId: string;
    readonly viewer: "client" | "owner";
    readonly retryAfter?: string | null;
  }): Promise<H02PedidoV1 | null> {
    const request = await this.clientAgentAccessRequestRepository.findByClientAndAgent(
      input.clientId,
      input.agentId,
    );
    if (!request) {
      return null;
    }
    const hasAccess = await this.clientAgentAccessRepository.hasAccess(
      request.clientId,
      request.agentId,
    );
    const estado = pedidoEstadoFromRequest(request.status, hasAccess);
    return {
      requestId: request.id,
      roundId: request.roundId,
      revision: request.revision,
      clientId: request.clientId,
      agentId: request.agentId,
      estado,
      eligibleActions: eligibleActionsForPedido({
        estado,
        viewer: input.viewer,
        debounced: false,
      }),
      retryAfter: input.retryAfter ?? null,
    };
  }

  async decideVersioned(decision: H02DecisaoV1): Promise<Result<H02ComprovanteV1>> {
    const supportId = randomUUID();
    const result =
      decision.action === "approve"
        ? await this.approveByOwner(decision.actorUserId, decision.requestId, {
            expectedRevision: decision.expectedRevision,
          })
        : await this.rejectByOwner(decision.actorUserId, decision.requestId, undefined, {
            expectedRevision: decision.expectedRevision,
          });
    if (!result.ok) {
      const conflicted = result.error.code === "CONFLICT";
      const forbidden = result.error.statusCode === 403;
      return ok({
        attemptId: decision.attemptId,
        requestId: decision.requestId,
        revision: decision.expectedRevision,
        estado: conflicted ? "conflict" : forbidden ? "forbidden" : "unknown",
        nextAction: conflicted ? "conferir" : forbidden ? "nenhuma" : "conferir",
        supportId,
      });
    }
    const request = await this.clientAgentAccessRequestRepository.findById(decision.requestId);
    return ok({
      attemptId: decision.attemptId,
      requestId: request?.id ?? decision.requestId,
      revision: request?.revision ?? decision.expectedRevision,
      estado: request?.status ?? "unknown",
      nextAction: "conferir",
      supportId,
    });
  }

  /**
   * H057/H058 typed GET for M03/W01. Review never writes. Status may expire
   * only the round bound to this code.
   */
  async readPublicLink(tokenId: string): Promise<H02PublicLinkViewV1 | null> {
    const summary = await this.approvalTokenRepository.findReviewSummaryById(tokenId);
    const token = summary === null ? await this.approvalTokenRepository.findById(tokenId) : null;
    if (summary === null && token === null) {
      return null;
    }
    const requestId = summary?.requestId ?? token?.requestId;
    if (requestId === undefined) {
      return null;
    }
    const request = await this.clientAgentAccessRequestRepository.findById(requestId);
    if (!request) {
      return null;
    }
    const tokenRoundId = summary?.tokenRoundId ?? token?.roundId;
    const currentRound = tokenMatchesCurrentRound(tokenRoundId, request.roundId);
    const expiresAt = summary?.expiresAt ?? token?.expiresAt;
    const tokenStatus =
      expiresAt !== undefined && isExpired(expiresAt)
        ? "expired"
        : currentRound
          ? "pending"
          : "superseded";
    const hasAccess = await this.clientAgentAccessRepository.hasAccess(
      request.clientId,
      request.agentId,
    );
    const estado = pedidoEstadoFromRequest(request.status, hasAccess);
    return {
      requestId: request.id,
      roundId: request.roundId,
      revision: request.revision,
      currentRound,
      estado,
      tokenStatus,
      clientEmail: summary?.clientEmail ?? "",
      clientName: summary?.clientName ?? "",
      agentId: request.agentId,
      ...(summary?.agentName !== undefined ? { agentName: summary.agentName } : {}),
      eligibleActions: currentRound
        ? eligibleActionsForPedido({ estado, viewer: "owner", debounced: false })
        : ["conferir"],
    };
  }

  private async resolveOwnerRequest(
    requestId: string,
    expectedRevision?: number,
  ): Promise<Result<ClientAgentAccessRequest>> {
    const [byId, byPublicRef] = await Promise.all([
      this.clientAgentAccessRequestRepository.findById(requestId),
      this.clientAgentAccessRequestRepository.findByPublicRef(requestId),
    ]);
    const resolved = resolveLegacyAccessRequestId({
      requestId,
      byId,
      byPublicRef,
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    });
    if (!resolved.ok) {
      return resolved.reason === "conflict"
        ? err(conflict("Access request round proof is missing"))
        : err(notFound("Access request"));
    }
    if (expectedRevision !== undefined && resolved.request.revision !== expectedRevision) {
      return err(conflict("Access request revision does not match"));
    }
    return ok(resolved.request);
  }

  private async notifyApprovedIfRoundHolds(
    requestId: string,
    roundId: string,
    clientEmail: string,
    agentId: string,
  ): Promise<void> {
    const current = await this.clientAgentAccessRequestRepository.findById(requestId);
    if (current === null || current.roundId !== roundId || current.status !== "approved") {
      return;
    }
    await notifyClientAccessApproved(this.emailSender, clientEmail, agentId);
  }

  private async notifyRejectedIfRoundHolds(
    requestId: string,
    roundId: string,
    clientEmail: string,
    agentId: string,
    reason?: string,
  ): Promise<void> {
    const current = await this.clientAgentAccessRequestRepository.findById(requestId);
    if (current === null || current.roundId !== roundId || current.status !== "rejected") {
      return;
    }
    await notifyClientAccessRejected(this.emailSender, clientEmail, agentId, reason);
  }

  private async assertAgentOwnership(ownerUserId: string, agentId: string): Promise<Result<void>> {
    const owner = await this.agentIdentityRepository.findOwnerUserId(agentId);
    if (owner === null) {
      return err(notFound(`Agent ${agentId}`));
    }
    if (owner !== ownerUserId) {
      return err(agentAccessDenied(agentId));
    }
    return ok(undefined);
  }

  private tokenPrefix(tokenId: string): string {
    return tokenId.slice(0, 8);
  }

  private recordPublicDecisionOutcome(
    decision: ClientAgentAccessPublicDecision,
    outcome: ClientAgentAccessPublicDecisionOutcome,
    startedAtMs: number,
  ): void {
    recordClientAgentAccessPublicDecisionFinished({
      decision,
      outcome,
      durationMs: Math.max(0, Date.now() - startedAtMs),
    });
  }

  private logClientAccessDecision(event: string, context: Record<string, unknown>): void {
    this.safeLog("info", event, context);
  }

  private safeLog(
    level: "info" | "warn" | "error",
    event: string,
    context: Record<string, unknown>,
  ): void {
    try {
      const safeContext = toSafeLogContext(context);
      if (level === "info") {
        logger.info(event, safeContext);
        return;
      }
      if (level === "warn") {
        logger.warn(event, safeContext);
        return;
      }
      logger.error(event, safeContext);
    } catch (logError: unknown) {
      logger.error("client_access_safe_log_failed", {
        event,
        message: logError instanceof Error ? logError.message : String(logError),
      });
    }
  }

  private logAccessTxnFailure(
    operation: string,
    error: unknown,
    context?: Record<string, unknown>,
  ): void {
    const base = {
      operation,
      message: error instanceof Error ? error.message : String(error),
      ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
      ...(context ?? {}),
    };
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      this.safeLog("error", "client_agent_access_txn_prisma_error", {
        ...base,
        prismaCode: error.code,
        meta: error.meta,
      });
      return;
    }
    this.safeLog("error", "client_agent_access_txn_failed", base);
  }
}
