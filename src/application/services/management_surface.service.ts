import type {
  IClientRepository,
  OwnerClientPage,
  OwnerClientRow,
} from "../../domain/repositories/client.repository.interface";
import type { IUserRepository } from "../../domain/repositories/user.repository.interface";
import { getAuthAccountMetricsSnapshot } from "../../shared/metrics/auth_account.metrics";
import { randomUUID } from "node:crypto";
import type { ClientAgentAccessRequestService } from "./client_agent_access_request.service";
import type { IManagementAttemptRepository } from "../../domain/repositories/management_attempt.repository.interface";
import { ManagementAttempt } from "../../domain/entities/management_attempt.entity";
import { managementContentHash } from "../../domain/management/access_cycle";
import type { ManagementGrant } from "../../domain/entities/management_grant.entity";
import type { IManagementGrantRepository } from "../../domain/repositories/management_grant.repository.interface";
import type { IAgentRepository } from "../../domain/repositories/agent.repository.interface";
import type { IAgentIdentityRepository } from "../../domain/repositories/agent_identity.repository.interface";
import type { IClientAgentAccessRepository } from "../../domain/repositories/client_agent_access.repository.interface";
import type { IClientAgentAccessRequestRepository } from "../../domain/repositories/client_agent_access_request.repository.interface";
import type {
  H03ProjectionPageV1,
  ManagementRequestCommand,
  H03RequestReceiptV1,
  H03VinculoGrantV1,
  H03PedidoMinimoV1,
} from "../management/h03_contract.v1";
import type { ManagementGrantService } from "./management_grant.service";
import {
  ManagementGrantProjectionService,
  type ManagementAgentRow,
  type ManagementAccessRequestRow,
} from "./management_grant_projection.service";
import { conflict, forbidden, notFound } from "../../shared/errors/http_errors";

export interface ManagementSession {
  readonly principalId: string;
  readonly principalType: "client" | "user";
  readonly origin: string;
}
export interface DelegatedView {
  readonly reviewRequest?: string;
  readonly approvedRequest?: string;
  readonly attemptId?: string;
  readonly grantId: string;
  readonly origin: string;
  readonly proof: string;
  readonly personaId: string | null;
  readonly agentIds?: readonly string[];
  readonly offset: number;
  readonly limit: number;
}
export type DelegatedCredentials = Omit<
  DelegatedView,
  "offset" | "limit" | "agentIds" | "reviewRequest" | "attemptId" | "approvedRequest"
>;
export class ManagementSurfaceService {
  private readonly projections = new ManagementGrantProjectionService();
  constructor(
    private readonly service: ManagementGrantService,
    private readonly grants: IManagementGrantRepository,
    private readonly agents: IAgentRepository,
    private readonly owners: IAgentIdentityRepository,
    private readonly access: IClientAgentAccessRepository,
    private readonly requests: IClientAgentAccessRequestRepository,
    private readonly cycle: ClientAgentAccessRequestService,
    private readonly attempts: IManagementAttemptRepository,
    private readonly users?: IUserRepository,
    private readonly clients?: IClientRepository,
  ) {}
  async list(session: ManagementSession): Promise<readonly H03VinculoGrantV1[]> {
    const grants = await this.grants.listByPrincipal(session.principalType, session.principalId);
    return grants
      .filter((g) => g.origin === session.origin && !g.isRevoked() && g.issue)
      .map((g) => this.service.toVinculo(g, g.issue!.bindingRevision));
  }
  async revoke(session: ManagementSession, id: string): Promise<void> {
    const grant = await this.grants.findById(id);
    if (
      !grant ||
      grant.principalType !== session.principalType ||
      grant.origin !== session.origin ||
      (grant.userId ?? grant.clientId) !== session.principalId
    )
      throw notFound("Grant");
    const result = await this.service.revoke({
      grantId: id,
      actor: "human_session",
      ...(grant.userId ? { actorUserId: grant.userId } : {}),
    });
    if (!result.ok) throw forbidden();
  }
  async adminPreview(
    adminId: string,
    query: { agentId?: string | undefined; userId?: string | undefined },
  ): Promise<Record<string, unknown>> {
    if (query.agentId) {
      const agent = await this.agents.findById(query.agentId);
      if (!agent) throw notFound("Agent not found");
      return {
        agentId: agent.agentId,
        name: agent.name,
        status: agent.status,
        profileVersion: agent.profileVersion,
        updatedAt: agent.updatedAt,
        links: (await this.access.listByAgentId(agent.agentId)).length,
      };
    }
    if (query.userId) {
      if (query.userId === adminId) throw forbidden();
      const user = await this.users?.findById(query.userId);
      if (!user) throw notFound("User not found");
      return {
        userId: user.id,
        status: user.status,
        role: user.role,
        authorityVersion: user.authorityVersion,
        blockedFromStatus: user.blockedFromStatus ?? null,
      };
    }
    return { counters: getAuthAccountMetricsSnapshot() };
  }

  async ownerClients(
    view: DelegatedCredentials,
    selected: readonly string[],
    page: OwnerClientPage,
  ): Promise<{ items: OwnerClientRow[]; offset: number; limit: number }> {
    const grant = await this.verify(view);
    const owner = grant.userId;
    const { agentId, clientId, offset, limit } = page;
    const clients = this.clients;
    if (
      !clients ||
      !owner ||
      grant.profile !== "owner" ||
      view.personaId !== null ||
      !grant.actions.includes(agentId ? "consultar_vinculos" : "consultar_clientes") ||
      (agentId && !selected.length) ||
      selected.some((id) => !grant.agentIds?.includes(id)) ||
      (agentId && !selected.includes(agentId))
    )
      throw forbidden();
    const checkOwner = async (): Promise<void> => {
      if (
        agentId &&
        (await this.owners.findOwnerUserIdsByAgentIds([agentId])).get(agentId) !== owner
      )
        throw forbidden();
    };
    await checkOwner();
    let items: OwnerClientRow[];
    if (clients.listOwnerRows) items = await clients.listOwnerRows(owner, page);
    else {
      const links = agentId ? await this.access.listByAgentId(agentId) : [];
      const rows = agentId
        ? await clients.findByIds(links.map((l) => l.clientId))
        : await clients.listByUserId(owner);
      items = rows
        .filter((row) => !clientId || row.id === clientId)
        .sort((a, b) => a.id.localeCompare(b.id))
        .slice(offset, offset + limit)
        .map((row) => ({
          clientId: row.id,
          status: row.status,
          ...(agentId ? { agentId } : {}),
          version: agentId
            ? links.find((l) => l.clientId === row.id)!.approvedAt.toISOString()
            : String(row.authorityVersion) + "." + row.updatedAt.getTime(),
        }));
    }
    await checkOwner();
    await this.verify(view);
    if (clientId && items.length !== 1) throw notFound("Client");
    return { items, offset, limit };
  }

  async adminRead(
    view: DelegatedCredentials,
    selected: readonly string[],
    query: {
      kind: "verify" | "catalog" | "metrics" | "userAgents" | "agent" | "user";
      userId?: string | undefined;
      agentId?: string | undefined;
    },
  ): Promise<Record<string, unknown>> {
    const grant = await this.verify(view);
    if (
      grant.profile !== "admin" ||
      !grant.userId ||
      view.personaId !== null ||
      selected.some((id) => !grant.agentIds?.includes(id))
    )
      throw forbidden();
    let result: Record<string, unknown>;
    if (query.kind === "verify") result = { admin: true };
    else if (query.kind === "catalog" || query.kind === "userAgents") {
      const rows = await this.agents.findByIds([...selected]);
      const owners =
        query.kind === "userAgents"
          ? await this.owners.findOwnerUserIdsByAgentIds([...selected])
          : null;
      result = {
        items: rows
          .filter(
            (a) =>
              selected.includes(a.agentId) &&
              (!owners || (!!query.userId && owners.get(a.agentId) === query.userId)),
          )
          .map(({ agentId, name, status }) => ({ agentId, name, status }))
          .sort((a, b) => a.agentId.localeCompare(b.agentId)),
      };
    } else {
      if (query.kind === "agent" && (!query.agentId || !selected.includes(query.agentId)))
        throw forbidden();
      result = await this.adminPreview(grant.userId, query);
    }
    await this.verify(view);
    return result;
  }

  private async verify(
    view: DelegatedCredentials,
    command?: ManagementRequestCommand,
  ): Promise<ManagementGrant> {
    const bound = await this.grants.findById(view.grantId);
    if (!bound?.issue || bound.personaId !== view.personaId) throw forbidden();
    const auth = await this.service.authorize(
      {
        origin: view.origin,
        personaId: view.personaId,
        proof: view.proof,
        selectedGrantIds: [view.grantId],
        authorityVersion: bound.authorityVersionAtIssue,
        credentialsUpdatedAt: new Date(bound.issue.credentialsUpdatedAt),
      },
      {
        action: command?.action ?? "consultar",
        clientId: bound.clientId ?? null,
        agentId: command?.agentId ?? null,
      },
    );
    if (!auth.ok || auth.value.id !== bound.id) throw forbidden();
    return auth.value;
  }
  async request(
    view: DelegatedCredentials,
    command: ManagementRequestCommand,
  ): Promise<H03RequestReceiptV1> {
    const grant = await this.verify(view, command);
    const clientId = grant.clientId;
    if (!clientId || grant.profile !== "client" || !view.personaId) throw forbidden();
    const { attemptId, agentId } = command;
    const contentHash = managementContentHash({ grantId: grant.id, clientId, command });
    const claim = new ManagementAttempt({
      id: attemptId,
      principalType: "client",
      clientId,
      action: command.action,
      targetType: "agent",
      targetId: agentId,
      contentHash,
      // Reserve a server-generated id. A claim alone does not prove that a request was created.
      ...(command.action === "primeiro_pedido_novo_id" ? { requestId: randomUUID() } : {}),
      status: "claimed",
      createdAt: new Date(),
      expiresAt: grant.expiresAt,
    });
    try {
      await this.attempts.save(claim, true);
    } catch (error) {
      const prior = await this.attempts.findById(attemptId);
      if (!prior) throw error;
      if (prior.contentHash !== contentHash || prior.clientId !== clientId)
        throw conflict("Attempt mismatch");
      await this.verify(view, command);
      return { attemptId, agentId, estado: "lost_response", replayed: true };
    }
    const revalidate = async (): Promise<void> => {
      await this.verify(view, command);
    };
    const result = await this.cycle.requestAccess(clientId, [agentId], {
      command,
      grantId: grant.id,
      ...(claim.requestId ? { firstRequestId: claim.requestId } : {}),
      revalidate,
    });
    await revalidate();
    if (!result.ok || result.value.alreadyApproved.length)
      throw conflict("Access request unavailable");
    return {
      attemptId,
      agentId,
      estado: result.value.debounced.length ? "debounced" : "pending",
      replayed: false,
    };
  }
  private async approvedForSetup(
    view: DelegatedView,
    requestId: string,
  ): Promise<H03ProjectionPageV1<ManagementAccessRequestRow & { approvedActive: true }>> {
    const agentId = view.agentIds?.[0];
    if (
      !agentId ||
      view.agentIds?.length !== 1 ||
      view.reviewRequest ||
      view.attemptId ||
      view.offset !== 0 ||
      view.limit !== 1
    )
      throw forbidden();
    const grant = await this.verify(view);
    const clientId = grant.clientId;
    if (
      !clientId ||
      grant.profile !== "client" ||
      !view.personaId ||
      !grant.agentIds?.includes(agentId)
    )
      throw forbidden();
    const row = await this.requests.findById(requestId);
    if (
      row?.status !== "approved" ||
      row.clientId !== clientId ||
      row.agentId !== agentId ||
      row.id !== requestId
    )
      throw forbidden();
    const agent = await this.agents.findAccessSnapshotById(agentId);
    if (
      agent?.status !== "active" ||
      agent.agentId !== agentId ||
      !(await this.access.hasAccess(clientId, agentId))
    )
      throw forbidden();
    const current = await this.requests.findByClientAndAgent(clientId, agentId);
    if (
      current?.status !== "approved" ||
      current.id !== row.id ||
      current.revision !== row.revision ||
      current.roundId !== row.roundId
    )
      throw forbidden();
    await this.verify(view);
    return {
      items: [
        {
          requestId,
          agentId,
          clientId,
          roundId: row.roundId,
          revision: row.revision,
          estado: "approved",
          approvedActive: true,
        },
      ],
      offset: 0,
      limit: 1,
      total: 1,
    };
  }
  private async ownFirstRequest(
    view: DelegatedView,
    attemptId: string,
  ): Promise<H03ProjectionPageV1<H03PedidoMinimoV1>> {
    const agentId = view.agentIds?.[0];
    if (
      !agentId ||
      view.agentIds?.length !== 1 ||
      view.reviewRequest ||
      view.offset !== 0 ||
      view.limit !== 1
    )
      throw forbidden();
    const command = { attemptId, agentId, action: "primeiro_pedido_novo_id" } as const;
    const grant = await this.verify(view, command);
    const clientId = grant.clientId;
    if (!clientId || grant.profile !== "client" || !view.personaId) throw forbidden();
    const claim = await this.attempts.findById(attemptId);
    if (
      !claim?.requestId ||
      claim.clientId !== clientId ||
      claim.action !== command.action ||
      claim.targetId !== agentId ||
      claim.contentHash !== managementContentHash({ grantId: grant.id, clientId, command })
    )
      throw forbidden();
    const row = await this.requests.findById(claim.requestId);
    // The first round alone uses the durable request id as publicRef. Reopening changes it.
    if (
      !row ||
      row.id !== claim.requestId ||
      row.publicRef !== row.id ||
      row.clientId !== clientId ||
      row.agentId !== agentId
    )
      throw forbidden();
    const estado =
      row.status === "approved" && !(await this.access.hasAccess(clientId, agentId))
        ? "revoked"
        : row.status;
    await this.verify(view, command);
    return { items: [{ requestId: row.id, agentId, estado }], offset: 0, limit: 1, total: 1 };
  }
  private async visible(grant: ManagementGrant, ids: string[]): Promise<string[]> {
    if (grant.clientId) return this.access.listAccessAgentIdsForClientIn(grant.clientId, ids);
    if (!grant.userId) throw forbidden();
    if (grant.profile === "admin") return ids;
    const owners = await this.owners.findOwnerUserIdsByAgentIds(ids);
    return ids.filter((id) => owners.get(id) === grant.userId);
  }
  async read(
    view: DelegatedView,
    resource: "agents" | "access-requests",
  ): Promise<
    H03ProjectionPageV1<ManagementAgentRow | ManagementAccessRequestRow | H03PedidoMinimoV1>
  > {
    if (view.approvedRequest) {
      if (resource !== "access-requests") throw forbidden();
      return this.approvedForSetup(view, view.approvedRequest);
    }
    if (view.attemptId) {
      if (resource !== "access-requests") throw forbidden();
      return this.ownFirstRequest(view, view.attemptId);
    }
    const grant = await this.verify(view);
    const { offset, limit, reviewRequest } = view;
    if (
      reviewRequest &&
      (grant.profile !== "owner" ||
        resource !== "access-requests" ||
        !grant.actions.includes("preparar_decisao") ||
        !grant.userId)
    )
      throw forbidden();
    const allowed = new Set(grant.agentIds ?? []);
    const selected = [...(view.agentIds ?? allowed)];
    if (selected.some((id) => !allowed.has(id))) throw forbidden();
    if (resource === "agents") {
      const rows = await this.agents.findByIds(await this.visible(grant, selected));
      const stillVisible = new Set(await this.visible(grant, selected));
      const items = rows
        .filter((row) => stillVisible.has(row.agentId) && row.status === "active")
        .map((row) => ({ agentId: row.agentId, name: row.name }))
        .sort((a, b) => a.agentId.localeCompare(b.agentId));
      await this.verify(view);
      return this.projections.projectAgents({ grant, items, offset, limit });
    }
    const rows = grant.clientId
      ? await this.requests.listByClientId(grant.clientId)
      : await this.requests.listByOwnerUserId(grant.userId!);
    const ids = new Set(selected);
    if (grant.userId) {
      const owners = await this.owners.findOwnerUserIdsByAgentIds([...ids]);
      for (const id of ids) if (owners.get(id) !== grant.userId) ids.delete(id);
    }
    const items = rows
      .filter(
        (row) =>
          ids.has(row.agentId) &&
          (!reviewRequest || (row.id === reviewRequest && row.status === "pending")),
      )
      .map((row) => ({
        requestId: row.id,
        agentId: row.agentId,
        clientId: row.clientId,
        estado: row.status,
        roundId: row.roundId,
        revision: row.revision,
        ...(reviewRequest ? { reviewAllowed: true } : {}),
      }))
      .sort((a, b) => a.requestId.localeCompare(b.requestId));
    await this.verify(view);
    const result = this.projections.projectAccessRequests({ grant, items, offset, limit });
    if (!result.ok) throw forbidden();
    return result.value;
  }
}
