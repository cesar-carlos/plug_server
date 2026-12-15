import type { AgentInstallationService } from "./agent_installation.service";
import type { Agent } from "../../domain/entities/agent.entity";
import type { IAgentRepository } from "../../domain/repositories/agent.repository.interface";
import type { IAgentIdentityRepository } from "../../domain/repositories/agent_identity.repository.interface";

export interface EnrichedAgent {
  readonly supportsProvisionalCleanup: boolean;
  readonly installationVersion: number;
  readonly agentId: string;
  readonly name: string;
  readonly tradeName: string | undefined;
  readonly document: string | undefined;
  readonly notes: string | undefined;
  /** Legacy alias for document. */
  readonly cnpjCpf: string | undefined;
  /** Legacy alias for notes. */
  readonly observation: string | undefined;
  readonly status: Agent["status"];
}

export interface UserAgentListFilter {
  readonly page?: number;
  readonly pageSize?: number;
}

export interface UserAgentsPage {
  readonly agents: EnrichedAgent[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export class UserAgentService {
  constructor(
    private readonly agentRepository: IAgentRepository,
    private readonly agentIdentityRepository: IAgentIdentityRepository,
    private readonly installations: Pick<
      AgentInstallationService,
      "versions" | "supportsProvisionalCleanup"
    >,
  ) {}

  /** Whether the user has an explicit user↔agent binding (does not require agent status active). */
  async isAgentLinkedToUser(userId: string, agentId: string): Promise<boolean> {
    return this.agentIdentityRepository.hasAccess(userId, agentId);
  }

  async listAgentIdsByUserId(userId: string): Promise<string[]> {
    return this.agentIdentityRepository.listAgentIdsByUserId(userId);
  }

  async listByUserId(userId: string): Promise<EnrichedAgent[]> {
    const agentIds = await this.agentIdentityRepository.listAgentIdsByUserId(userId);
    return this.enrichAgents(agentIds);
  }

  async listByUserIdPage(userId: string, filter?: UserAgentListFilter): Promise<UserAgentsPage> {
    const pageResult = await this.agentIdentityRepository.listAgentIdsPageByUserId(userId, filter);
    const agents = await this.enrichAgents(pageResult.agentIds);
    return {
      agents,
      total: pageResult.total,
      page: pageResult.page,
      pageSize: pageResult.pageSize,
    };
  }

  private async enrichAgents(agentIds: readonly string[]): Promise<EnrichedAgent[]> {
    const [agents, versions] = await Promise.all([
      this.agentRepository.findByIds([...agentIds]),
      this.installations.versions(agentIds),
    ]);
    const agentsById = new Map(agents.map((agent) => [agent.agentId, agent] as const));

    return agentIds
      .map((agentId) => agentsById.get(agentId))
      .filter((agent): agent is Agent => agent !== undefined)
      .map((agent) => ({
        agentId: agent.agentId,
        supportsProvisionalCleanup: this.installations.supportsProvisionalCleanup,
        installationVersion: versions.get(agent.agentId) ?? 0,
        name: agent.name,
        tradeName: agent.tradeName,
        document: agent.document,
        notes: agent.notes,
        cnpjCpf: agent.document,
        observation: agent.notes,
        status: agent.status,
      }));
  }
}
