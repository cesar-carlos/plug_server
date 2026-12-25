import { createHash, randomUUID } from "node:crypto";

import { ManagementGrant } from "../../domain/entities/management_grant.entity";
import {
  allowsNewAgentIds,
  normalizeGrantActions,
  type H03GrantAction,
} from "../../domain/management/grant_actions";
import {
  grantAllowsAction,
  grantAllowsAgentRequest,
  minExpiry,
  mixedAgentBatch,
  permissionsContainedBy,
} from "../../domain/management/grant_authorization";
import type { IManagementPrincipalPort } from "../../domain/ports/management_principal.port";
import type { IManagementGrantRepository } from "../../domain/repositories/management_grant.repository.interface";
import { AppError } from "../../shared/errors/app_error";
import { conflict, forbidden, unauthorized } from "../../shared/errors/http_errors";
import { ok } from "../../shared/errors/result";
import { managementError as err, type ManagementResult } from "../management/management_result";
import type {
  H03AuthorizeIntentV1,
  H03ErroV1,
  H03IssueReceiptV1,
  H03VinculoGrantV1,
} from "../management/h03_contract.v1";
import {
  assertOpaqueManagementGrantProof,
  createManagementGrantProof,
  hashManagementGrantProof,
  isJwtLike,
  opaqueAccountRef,
} from "../management/management_grant_proof";

export interface ManagementGrantIssueInput {
  readonly attemptId: string;
  readonly profile: "client" | "owner" | "admin";
  readonly principalType: "user" | "client";
  readonly principalId: string;
  readonly personaId: string | null;
  readonly origin: string;
  readonly actions: readonly string[];
  readonly agentIds: readonly string[];
  readonly expiresAt: Date;
  readonly authorityVersion: number;
  readonly credentialsUpdatedAt: Date;
  readonly bindingRevision: number;
  readonly actor: "human_session";
  readonly ceiling?: {
    readonly actions: readonly string[];
    readonly agentIds: readonly string[] | null;
  };
}

export interface ManagementGrantProofPresentation {
  readonly proof: string;
  readonly origin: string;
  readonly authorityVersion: number;
  readonly credentialsUpdatedAt: Date;
  readonly personaId: string | null;
  readonly selectedGrantIds?: readonly string[];
}

const contentHashOf = (input: ManagementGrantIssueInput): string =>
  createHash("sha256")
    .update(
      JSON.stringify({
        profile: input.profile,
        principalType: input.principalType,
        principalId: input.principalId,
        personaId: input.personaId,
        origin: input.origin,
        actions: [...input.actions].sort(),
        agentIds: [...input.agentIds].sort(),
        expiresAt: input.expiresAt.toISOString(),
        bindingRevision: input.bindingRevision,
      }),
    )
    .digest("hex");

const gestaoError = (error: AppError, supportId: string): H03ErroV1 => {
  const httpStatus =
    error.statusCode === 401 ||
    error.statusCode === 403 ||
    error.statusCode === 409 ||
    error.statusCode === 429 ||
    error.statusCode === 503
      ? error.statusCode
      : error.statusCode === 400
        ? 400
        : 403;
  const code: H03ErroV1["code"] =
    httpStatus === 401
      ? "GESTAO_AUTH_REQUIRED"
      : httpStatus === 409
        ? "GESTAO_VERSION_CONFLICT"
        : httpStatus === 429
          ? "GESTAO_LIMIT_EXCEEDED"
          : httpStatus === 503
            ? "GESTAO_UNAVAILABLE"
            : httpStatus === 400
              ? "GESTAO_VALIDATION"
              : "GESTAO_FORBIDDEN";
  return { code, httpStatus, supportId, retry: false };
};

export class ManagementGrantService {
  constructor(
    private readonly grants: IManagementGrantRepository,
    private readonly principals: IManagementPrincipalPort,
    private readonly registeredOrigins: ReadonlySet<string>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async issue(input: ManagementGrantIssueInput): Promise<ManagementResult<H03IssueReceiptV1>> {
    const supportId = input.attemptId;
    if (input.actor !== "human_session") {
      return err(gestaoError(forbidden("Delegated credential cannot issue grants"), supportId));
    }
    const hashed = contentHashOf(input);
    const originCheck = this.assertOrigin(input.origin, supportId);
    if (!originCheck.ok) {
      return originCheck;
    }
    const principal = await this.principals.read(input.principalType, input.principalId);
    if (!principal || principal.status !== "active") {
      return err(gestaoError(forbidden("Principal is not active"), supportId));
    }
    if (principal.authorityVersion !== input.authorityVersion) {
      return err(gestaoError(unauthorized("Invalid or expired access token"), supportId));
    }
    if (principal.credentialsUpdatedAt.getTime() !== input.credentialsUpdatedAt.getTime()) {
      return err(gestaoError(unauthorized("Invalid or expired access token"), supportId));
    }
    if (input.profile === "client") {
      if (input.principalType !== "client" || input.personaId === null) {
        return err(gestaoError(forbidden("Client grant requires persona and account"), supportId));
      }
    }
    if (input.profile === "owner" || input.profile === "admin") {
      if (input.principalType !== "user") {
        return err(
          gestaoError(forbidden("Owner grant requires the management identity"), supportId),
        );
      }
    }
    if (input.profile === "admin" && principal.role !== "admin") {
      return err(gestaoError(forbidden("Admin profile requires a current admin role"), supportId));
    }

    const actions = normalizeGrantActions(input.actions);
    if (
      actions.some((a) => a === "consultar_clientes" || a === "consultar_vinculos") &&
      (input.profile !== "owner" || input.personaId !== null || !actions.includes("consultar"))
    ) {
      return err(gestaoError(forbidden("Owner grant required"), supportId));
    }
    if (actions.length === 0) {
      return err(gestaoError(forbidden("Omission grants zero management"), supportId));
    }
    if (input.ceiling) {
      const contained = permissionsContainedBy(
        { actions, agentIds: input.agentIds },
        input.ceiling,
      );
      if (!contained) {
        return err(gestaoError(forbidden("Delegation may only restrict"), supportId));
      }
    }
    if (input.expiresAt.getTime() <= this.now().getTime()) {
      return err(gestaoError(forbidden("Grant expiry is not in the future"), supportId));
    }

    const prior = await this.grants.findByAttemptId(input.attemptId);
    if (prior) {
      if (
        prior.issue?.contentHash !== hashed ||
        prior.isRevoked(this.now()) ||
        prior.issue.credentialsUpdatedAt !== principal.credentialsUpdatedAt.getTime() ||
        prior.authorityVersionAtIssue !== principal.authorityVersion
      )
        return err(gestaoError(conflict("Grant attempt content changed"), supportId));
      return ok({
        grantId: prior.id,
        proof: "",
        grant: this.toVinculo(prior, prior.issue.bindingRevision),
      });
    }
    const proof = createManagementGrantProof();
    const grant = new ManagementGrant({
      id: randomUUID(),
      issue: {
        attemptId: input.attemptId,
        contentHash: hashed,
        credentialsUpdatedAt: input.credentialsUpdatedAt.getTime(),
        bindingRevision: input.bindingRevision,
      },
      principalType: input.principalType,
      profile: input.profile,
      origin: input.origin,
      proofHash: hashManagementGrantProof(proof),
      actions,
      agentIds: [...input.agentIds],
      personaId: input.personaId,
      authorityVersionAtIssue: principal.authorityVersion,
      expiresAt: input.expiresAt,
      revokedAt: null,
      createdAt: this.now(),
      ...(input.principalType === "user" ? { userId: input.principalId } : {}),
      ...(input.principalType === "client" ? { clientId: input.principalId } : {}),
    });
    try {
      await this.grants.save(grant);
    } catch (error: unknown) {
      if (error instanceof AppError && error.code === "CONFLICT") {
        return err(gestaoError(error, supportId));
      }
      throw error;
    }
    return ok({
      grantId: grant.id,
      proof,
      grant: this.toVinculo(grant, input.bindingRevision),
    });
  }

  async listPublic(
    principalType: "user" | "client",
    principalId: string,
  ): Promise<readonly H03VinculoGrantV1[]> {
    const rows = await this.grants.listByPrincipal(principalType, principalId);
    const now = this.now();
    return rows
      .filter((grant) => !grant.isRevoked(now))
      .map((grant) => this.toVinculo(grant, grant.issue?.bindingRevision ?? 1));
  }

  async revoke(input: {
    readonly grantId: string;
    readonly actor: "human_session";
    readonly actorUserId?: string;
  }): Promise<ManagementResult<H03VinculoGrantV1>> {
    const supportId = input.grantId;
    if (input.actor !== "human_session") {
      return err(gestaoError(forbidden("Delegated credential cannot revoke grants"), supportId));
    }
    const revoked = await this.grants.revoke(input.grantId, input.actorUserId, this.now());
    if (!revoked) {
      return err(gestaoError(forbidden("Grant unavailable"), supportId));
    }
    return ok(this.toVinculo(revoked, revoked.issue?.bindingRevision ?? 1));
  }

  async readAttempt(attemptId: string): Promise<H03VinculoGrantV1 | null> {
    const grant = await this.grants.findByAttemptId(attemptId);
    if (!grant) {
      return null;
    }
    return this.toVinculo(grant, grant.issue?.bindingRevision ?? 1);
  }

  async authorize(
    presentation: ManagementGrantProofPresentation,
    intent: H03AuthorizeIntentV1,
  ): Promise<ManagementResult<ManagementGrant>> {
    const supportId = randomUUID();
    if (isJwtLike(presentation.proof) || !assertOpaqueManagementGrantProof(presentation.proof)) {
      return err(gestaoError(unauthorized("Invalid delegation"), supportId));
    }
    const originCheck = this.assertOrigin(presentation.origin, supportId);
    if (!originCheck.ok) {
      return originCheck;
    }
    const grant = await this.grants.findActiveByProofHash(
      hashManagementGrantProof(presentation.proof),
    );
    if (!grant) {
      return err(gestaoError(forbidden("Grant unavailable"), supportId));
    }
    if (grant.origin !== presentation.origin) {
      return err(gestaoError(forbidden("Grant origin mismatch"), supportId));
    }
    const now = this.now();
    if (grant.isRevoked(now)) {
      return err(gestaoError(forbidden("Grant unavailable"), supportId));
    }
    const principalId = grant.principalType === "user" ? grant.userId : grant.clientId;
    if (principalId === undefined) {
      return err(gestaoError(forbidden("Grant unavailable"), supportId));
    }
    const principal = await this.principals.read(grant.principalType, principalId);
    if (!principal || principal.status !== "active") {
      return err(gestaoError(forbidden("Principal is not active"), supportId));
    }
    if (grant.profile === "admin" && principal.role !== "admin")
      return err(gestaoError(forbidden("Admin role lost"), supportId));
    if (principal.authorityVersion !== presentation.authorityVersion) {
      return err(gestaoError(unauthorized("Invalid or expired access token"), supportId));
    }
    if (principal.authorityVersion !== grant.authorityVersionAtIssue) {
      return err(gestaoError(forbidden("Grant fence moved"), supportId));
    }
    if (principal.credentialsUpdatedAt.getTime() !== presentation.credentialsUpdatedAt.getTime()) {
      return err(gestaoError(unauthorized("Invalid or expired access token"), supportId));
    }
    const issuedCredentials = grant.issue?.credentialsUpdatedAt;
    if (
      issuedCredentials === undefined ||
      issuedCredentials !== principal.credentialsUpdatedAt.getTime()
    ) {
      return err(gestaoError(forbidden("Grant fence moved"), supportId));
    }
    if (grant.profile === "client") {
      if (grant.personaId === null || grant.personaId !== presentation.personaId) {
        return err(gestaoError(forbidden("Persona mismatch"), supportId));
      }
      if (intent.clientId === null || grant.clientId !== intent.clientId) {
        return err(gestaoError(forbidden("Account scopes do not mix"), supportId));
      }
    }
    if (grant.profile !== "client" && presentation.personaId !== null) {
      return err(gestaoError(forbidden("Owner grant has no persona"), supportId));
    }
    const selected = presentation.selectedGrantIds;
    if (selected !== undefined && selected.length === 0) {
      return err(gestaoError(forbidden("Omission grants zero management"), supportId));
    }
    if (selected !== undefined && !selected.includes(grant.id)) {
      return err(gestaoError(forbidden("Grant is not in the current consent"), supportId));
    }
    const agentIds = intent.agentIds ?? (intent.agentId !== null ? [intent.agentId] : []);
    if (mixedAgentBatch({ selectedAgentIds: grant.agentIds, requestedAgentIds: agentIds })) {
      return err(gestaoError(forbidden("Selected and new agent ids do not mix"), supportId));
    }
    const requestActions: ReadonlySet<H03GrantAction> = new Set([
      "primeiro_pedido_selecionados",
      "primeiro_pedido_novo_id",
      "reenviar",
      "reabrir",
    ]);
    if (requestActions.has(intent.action)) {
      const allowed = grantAllowsAgentRequest({
        grant: { actions: grant.actions, agentIds: grant.agentIds },
        action: intent.action as
          "primeiro_pedido_selecionados" | "primeiro_pedido_novo_id" | "reenviar" | "reabrir",
        agentIds,
      });
      if (!allowed) {
        return err(gestaoError(forbidden("Action is not granted"), supportId));
      }
    } else {
      const allowed = grantAllowsAction({
        grant: { actions: grant.actions, agentIds: grant.agentIds },
        action: intent.action,
        agentId: intent.agentId,
        now,
        expiresAt: grant.expiresAt,
      });
      if (!allowed) {
        return err(gestaoError(forbidden("Action is not granted"), supportId));
      }
    }
    return ok(grant);
  }

  effectiveExpiry(grant: ManagementGrant, consentExpiry: Date | null): Date | null {
    return minExpiry(grant.expiresAt, consentExpiry);
  }

  toVinculo(grant: ManagementGrant, revision: number): H03VinculoGrantV1 {
    const principalId =
      grant.principalType === "user" ? (grant.userId ?? "") : (grant.clientId ?? "");
    return {
      grantId: grant.id,
      accountRef: opaqueAccountRef(grant.principalType, principalId),
      clientId: grant.clientId ?? null,
      revision,
      agentIds: grant.agentIds === null ? [] : [...grant.agentIds],
      actions: normalizeGrantActions(grant.actions),
      newIds: allowsNewAgentIds(grant.actions),
      expiresAt: grant.expiresAt.toISOString(),
    };
  }

  private assertOrigin(origin: string, supportId: string): ManagementResult<true> {
    if (!this.registeredOrigins.has(origin)) {
      return err(gestaoError(forbidden("MCP origin is not registered"), supportId));
    }
    return ok(true);
  }
}
