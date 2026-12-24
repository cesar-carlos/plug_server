import type { Agent } from "../../domain/entities/agent.entity";
import type { IAgentIdentityRepository } from "../../domain/repositories/agent_identity.repository.interface";
import type { IAgentRepository } from "../../domain/repositories/agent.repository.interface";
import type { IClientAgentAccessRepository } from "../../domain/repositories/client_agent_access.repository.interface";
import { conflict, forbidden, notFound } from "../../shared/errors/http_errors";
import { err, ok, type Result } from "../../shared/errors/result";

export type GestaoF09AdminScope = "users" | "catalog" | "metrics";

export interface GestaoF09AdminPrincipal {
  readonly userId: string;
  readonly admin: boolean;
  readonly scopes: readonly GestaoF09AdminScope[];
}

export interface GestaoF09CatalogFilter {
  readonly search: string | null;
  readonly status: "active" | "inactive" | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface GestaoF09AgentProjection {
  readonly agentId: string;
  readonly name: string;
  readonly status: "active" | "inactive";
  readonly connectionObservedOnThisInstance: false;
}

export interface GestaoF09DeactivateImpact {
  readonly agentId: string;
  readonly status: "inactive" | "active";
  readonly ownerBindings: number;
  readonly clientBindings: number;
  readonly preserved: true;
}

export interface GestaoF09MetricsSummary {
  readonly collectedAt: string;
  readonly processAlive: true;
  readonly counters: {
    readonly usersBlocked: number;
    readonly agentsInactive: number;
  };
}

/**
 * Isolated F09 hub service. Ownership is AgentIdentity, never lastLoginUserId.
 * Observation is never a live F04 socket.
 */
export class GestaoF09AdminService {
  constructor(
    private readonly agents: IAgentRepository,
    private readonly identities: IAgentIdentityRepository,
    private readonly clientAccess: Pick<IClientAgentAccessRepository, "listByAgentId">,
  ) {}

  assertAdminScope(principal: GestaoF09AdminPrincipal, scope: GestaoF09AdminScope): Result<void> {
    if (!principal.admin) {
      return err(forbidden("Insufficient permissions"));
    }
    if (!principal.scopes.includes(scope)) {
      return err(forbidden("Insufficient permissions"));
    }
    return ok(undefined);
  }

  async listUserAgents(
    principal: GestaoF09AdminPrincipal,
    targetUserId: string,
    filter: GestaoF09CatalogFilter,
  ): Promise<
    Result<{ readonly items: readonly GestaoF09AgentProjection[]; readonly total: number }>
  > {
    const allowed = this.assertAdminScope(principal, "users");
    if (!allowed.ok) {
      return allowed;
    }
    const agentIds = await this.identities.listAgentIdsByUserId(targetUserId);
    const found = await this.agents.findByIds([...agentIds]);
    const scoped = found.filter((agent) => {
      if (filter.status !== null && agent.status !== filter.status) {
        return false;
      }
      if (
        filter.search !== null &&
        !agent.name.toLowerCase().includes(filter.search.toLowerCase())
      ) {
        return false;
      }
      return true;
    });
    const total = scoped.length;
    const start = (filter.page - 1) * filter.pageSize;
    const items = scoped.slice(start, start + filter.pageSize).map((agent) => this.project(agent));
    return ok({ items, total });
  }

  async deactivate(
    principal: GestaoF09AdminPrincipal,
    agentId: string,
  ): Promise<Result<GestaoF09DeactivateImpact>> {
    const allowed = this.assertAdminScope(principal, "catalog");
    if (!allowed.ok) {
      return allowed;
    }
    const agent = await this.agents.findById(agentId);
    if (!agent) {
      return err(notFound("Agent"));
    }
    const deactivated = agent.deactivate();
    await this.agents.update(deactivated);
    const owner = await this.identities.findOwnerUserId(agentId);
    const clientBindings = (await this.clientAccess.listByAgentId(agentId)).length;
    return ok({
      agentId,
      status: deactivated.status,
      ownerBindings: owner === null ? 0 : 1,
      clientBindings,
      preserved: true,
    });
  }

  metricsSummary(
    principal: GestaoF09AdminPrincipal,
    counters: GestaoF09MetricsSummary["counters"],
  ): Result<GestaoF09MetricsSummary> {
    const allowed = this.assertAdminScope(principal, "metrics");
    if (!allowed.ok) {
      return allowed;
    }
    return ok({
      collectedAt: new Date().toISOString(),
      processAlive: true,
      counters,
    });
  }

  rejectUnknownReactivation(): Result<never> {
    return err(conflict("Reactivation requires a previously approved account"));
  }

  private project(agent: Agent): GestaoF09AgentProjection {
    return {
      agentId: agent.agentId,
      name: agent.name,
      status: agent.status,
      connectionObservedOnThisInstance: false,
    };
  }
}
