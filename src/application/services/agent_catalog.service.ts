import type { IAgentCatalogQueryPort } from "../../domain/ports/agent_catalog_query.port";
import { isCurrentAdminRole } from "../../domain/policies/account_authority.policy";
import type { Agent } from "../../domain/entities/agent.entity";
import type {
  AgentListFilter,
  IAgentRepository,
  PaginatedAgentList,
} from "../../domain/repositories/agent.repository.interface";
import { conflict, notFound } from "../../shared/errors/http_errors";
import { type Result, ok, err } from "../../shared/errors/result";
import { type AgentCatalogPageCache, agentCatalogPageKey } from "./agent_catalog_page_cache";

export interface AgentCatalogDeps {
  /** Called after an agent is deactivated. Use to bust per-agent access caches. */
  readonly onAgentDeactivated?: (agentId: string) => void;
  /** Optional page cache. Absent callers always read the catalog query. */
  readonly pages?: AgentCatalogPageCache;
}

export class AgentCatalogService {
  constructor(
    private readonly agentRepository: IAgentRepository,
    private readonly catalogQuery: IAgentCatalogQueryPort,
    private readonly deps?: AgentCatalogDeps,
  ) {}

  async deactivate(agentId: string, expected?: string): Promise<Result<Agent>> {
    const agent = await this.agentRepository.findById(agentId);
    if (!agent) {
      return err(notFound(`Agent ${agentId}`));
    }

    const deactivated = agent.deactivate();
    if (expected !== undefined) {
      if (
        expected !== agent.updatedAt.toISOString() ||
        !(await this.agentRepository.deactivateCurrent?.(deactivated, agent.updatedAt))
      )
        return err(conflict("Agent version changed"));
    } else await this.agentRepository.update(deactivated);
    this.deps?.onAgentDeactivated?.(agentId);
    return ok(deactivated);
  }

  async findById(agentId: string): Promise<Result<Agent>> {
    const agent = await this.agentRepository.findById(agentId);
    if (!agent) {
      return err(notFound(`Agent ${agentId}`));
    }
    return ok(agent);
  }

  async listVisiblePage(
    principal: { readonly sub: string; readonly currentRole: string },
    filter?: AgentListFilter,
    authorization?: "personal" | "global",
  ): Promise<PaginatedAgentList> {
    const scope =
      authorization !== "personal" && isCurrentAdminRole(principal.currentRole)
        ? { kind: "all" as const }
        : { kind: "user" as const, userId: principal.sub };
    const load = (): Promise<PaginatedAgentList> =>
      this.catalogQuery.findCatalogPage(scope, filter);
    const pages = this.deps?.pages;
    if (pages === undefined) return load();
    return pages.load(agentCatalogPageKey(scope, filter), load);
  }

  async listAll(filter?: AgentListFilter): Promise<PaginatedAgentList> {
    return this.agentRepository.findAll(filter);
  }
}
