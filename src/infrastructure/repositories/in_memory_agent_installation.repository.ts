import type {
  IAgentInstallationRepository,
  InstallationState,
  RotateInstallation,
  SessionLease,
} from "../../domain/repositories/agent_installation.repository.interface";
export class InMemoryAgentInstallationRepository implements IAgentInstallationRepository {
  private readonly state = new Map<string, InstallationState>();
  private readonly sessions = new Map<string, { lease: string; until: number }>();
  async read(id: string): Promise<InstallationState | null> {
    return this.state.get(id) ?? null;
  }
  async versions(ids: readonly string[]): Promise<Map<string, number>> {
    return new Map(ids.map((id) => [id, this.state.get(id)?.installationVersion ?? 0]));
  }
  private active(id: string): boolean {
    return (this.sessions.get(id)?.until ?? 0) > Date.now();
  }
  async rotate(i: RotateInstallation): Promise<boolean> {
    if (
      this.active(i.agentId) ||
      (this.state.get(i.agentId)?.installationVersion ?? 0) !== i.expectedInstallationVersion
    )
      return false;
    this.state.set(i.agentId, {
      userId: i.userId,
      installationId: i.installationId,
      installationHash: i.installationHash,
      installationVersion: i.expectedInstallationVersion + 1,
    });
    return true;
  }
  async claim(s: SessionLease, takeover: boolean): Promise<boolean> {
    if (
      (this.state.get(s.agentId)?.installationVersion ?? 0) !== s.version ||
      (this.active(s.agentId) && !(takeover && s.version === 0))
    )
      return false;
    this.sessions.set(s.agentId, { lease: s.lease, until: Date.now() + 60000 });
    return true;
  }
  async renew(s: SessionLease): Promise<boolean> {
    if (!this.active(s.agentId) || this.sessions.get(s.agentId)?.lease !== s.lease) return false;
    this.sessions.set(s.agentId, { lease: s.lease, until: Date.now() + 60000 });
    return true;
  }
  async release(s: SessionLease): Promise<void> {
    if (this.sessions.get(s.agentId)?.lease === s.lease) this.sessions.delete(s.agentId);
  }
}
