import { badRequest, conflict } from "../../shared/errors/http_errors";
import type { Result } from "../../shared/errors/result";
import { ok } from "../../shared/errors/result";
import { AppError } from "../../shared/errors/app_error";
import type { IManagementAttemptRepository } from "../../domain/repositories/management_attempt.repository.interface";
import { managementContentHash } from "../../domain/management/access_cycle";
import type {
  H02ComprovanteV1,
  H02DecisaoV1,
  H02PedidoV1,
  H02PublicLinkViewV1,
} from "../management/h02_contract.v1";
import { newAccessAttempt } from "./client_agent_access_cycle_records";
import type { ClientAgentAccessDecisionService } from "./client_agent_access_decision.service";
import type { ClientAgentAccessRequestService } from "./client_agent_access_request.service";

const decisionContentHash = (decision: H02DecisaoV1): string =>
  managementContentHash({
    action: decision.action,
    agentId: null,
    requestId: decision.requestId,
    expectedRevision: decision.expectedRevision,
  });

const conferirComprovante = (
  decision: Pick<H02DecisaoV1, "attemptId" | "requestId" | "expectedRevision">,
  estado: H02ComprovanteV1["estado"],
  nextAction: H02ComprovanteV1["nextAction"] = "conferir",
): H02ComprovanteV1 => ({
  attemptId: decision.attemptId,
  requestId: decision.requestId,
  revision: decision.expectedRevision,
  estado,
  nextAction,
  supportId: decision.attemptId,
});

/**
 * Typed H02 cycle for M03/W01. GET helpers have no extra effects beyond the
 * same-round status expiry already owned by {@link ClientAgentAccessDecisionService}.
 * F01/F02 must reuse the request/decision writers; do not add a parallel path.
 */
export class ClientAgentAccessCycleService {
  constructor(
    private readonly requests: ClientAgentAccessRequestService,
    private readonly decisions: ClientAgentAccessDecisionService,
    private readonly attempts: IManagementAttemptRepository,
  ) {}

  async claimHttpDecision(
    actor: { userId: string; requestId: string } | { token: string },
    action: "approve" | "reject",
    proof: {
      attemptId?: string | undefined;
      expectedRevision?: number | undefined;
      publicRef?: string | undefined;
    },
  ): Promise<{ expectedRevision?: number }> {
    const { attemptId, expectedRevision, publicRef } = proof;
    if (attemptId === undefined && expectedRevision === undefined && publicRef === undefined)
      return {};
    if (!attemptId || expectedRevision === undefined) throw badRequest("Incomplete decision proof");
    const target = await this.decisions.verifyDecisionTarget({
      actor,
      expectedRevision,
      publicRef,
    });
    if (await this.attempts.findById(attemptId)) throw conflict("Check the previous decision");
    await this.attempts.save(
      newAccessAttempt({ attemptId, principalType: "user", ...target, action, expectedRevision }),
    );
    return { expectedRevision };
  }

  async readPair(input: {
    readonly clientId: string;
    readonly agentId: string;
    readonly viewer: "client" | "owner";
  }): Promise<H02PedidoV1 | null> {
    return this.decisions.readPair(input);
  }

  async decide(decision: H02DecisaoV1): Promise<Result<H02ComprovanteV1>> {
    const existing = await this.attempts.findById(decision.attemptId);
    if (existing) {
      if (existing.contentHash !== decisionContentHash(decision)) {
        return ok(conferirComprovante(decision, "conflict"));
      }
      return ok(conferirComprovante(decision, "lost_response"));
    }

    try {
      await this.attempts.save(
        newAccessAttempt({
          attemptId: decision.attemptId,
          principalType: "user",
          userId: decision.actorUserId,
          action: decision.action,
          requestId: decision.requestId,
          expectedRevision: decision.expectedRevision,
        }),
      );
    } catch (error: unknown) {
      if (error instanceof AppError && error.code === "CONFLICT") {
        return ok(conferirComprovante(decision, "conflict"));
      }
      throw error;
    }

    return this.decisions.decideVersioned(decision);
  }

  async readAttempt(attemptId: string): Promise<H02ComprovanteV1 | null> {
    const attempt = await this.attempts.findById(attemptId);
    if (!attempt) {
      return null;
    }
    return {
      attemptId: attempt.id,
      requestId: attempt.requestId ?? null,
      revision: attempt.expectedRevision ?? null,
      estado: "lost_response",
      nextAction: "conferir",
      supportId: attempt.id,
    };
  }

  /** H057 — review GET, no write. */
  async readPublicReview(tokenId: string): Promise<H02PublicLinkViewV1 | null> {
    return this.decisions.readPublicLink(tokenId);
  }

  /**
   * H058 — status GET. May expire only the pending row of this code's round.
   * An old code never expires a newer round.
   */
  async readPublicStatus(tokenId: string): Promise<H02PublicLinkViewV1 | null> {
    await this.decisions.getRequestStatusByToken(tokenId);
    return this.decisions.readPublicLink(tokenId);
  }

  /** H059 — public approve uses the same approval transaction as the inbox. */
  async approveByPublicToken(
    tokenId: string,
    attemptId: string,
  ): Promise<Result<H02ComprovanteV1>> {
    const result = await this.decisions.approveByToken(tokenId);
    return this.comprovanteFromTokenDecision(result, attemptId, "approve");
  }

  /** H060 — public reject uses the same approval transaction as the inbox. */
  async rejectByPublicToken(
    tokenId: string,
    attemptId: string,
    reason?: string,
  ): Promise<Result<H02ComprovanteV1>> {
    const result = await this.decisions.rejectByToken(tokenId, reason);
    return this.comprovanteFromTokenDecision(result, attemptId, "reject");
  }

  requestAccess(
    clientId: string,
    agentIds: string[],
  ): ReturnType<ClientAgentAccessRequestService["requestAccess"]> {
    return this.requests.requestAccess(clientId, agentIds);
  }

  private comprovanteFromTokenDecision(
    result: Awaited<ReturnType<ClientAgentAccessDecisionService["approveByToken"]>>,
    attemptId: string,
    action: "approve" | "reject",
  ): Result<H02ComprovanteV1> {
    if (!result.ok) {
      const conflicted = result.error.code === "CONFLICT";
      const forbidden = result.error.statusCode === 403;
      return ok({
        attemptId,
        requestId: null,
        revision: null,
        estado: conflicted ? "conflict" : forbidden ? "forbidden" : "unknown",
        nextAction: conflicted ? "conferir" : forbidden ? "nenhuma" : "conferir",
        supportId: attemptId,
      });
    }
    return ok({
      attemptId,
      requestId: null,
      revision: null,
      estado: action === "approve" ? "approved" : "rejected",
      nextAction: "conferir",
      supportId: attemptId,
    });
  }
}
