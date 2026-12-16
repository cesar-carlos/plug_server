export interface InstallationState {
  readonly provisionalHash?: string | null;
  readonly userId: string;
  readonly installationVersion: number;
  readonly installationId: string | null;
  readonly installationHash: string | null;
}
export interface RotateInstallation {
  readonly provisional?: { agentId: string; hash: string };
  readonly userId: string;
  readonly agentId: string;
  readonly expectedInstallationVersion: number;
  readonly installationId: string;
  readonly installationHash: string;
  readonly credentialsUpdatedAt: Date;
}
export interface SessionLease {
  readonly agentId: string;
  readonly userId: string;
  readonly version: number;
  readonly lease: string;
}
export interface IAgentInstallationRepository {
  read(agentId: string): Promise<InstallationState | null>;
  versions(agentIds: readonly string[]): Promise<Map<string, number>>;
  rotate(input: RotateInstallation): Promise<boolean>;
  claim(session: SessionLease, allowLegacyTakeover: boolean, proof?: string): Promise<boolean>;
  renew(session: SessionLease): Promise<boolean>;
  release(session: SessionLease, used?: boolean): Promise<void>;
  retired?(id: string): Promise<boolean>;
  seedProvisional?(id: string, userId: string, hash: string): Promise<void>;
  takeCleanup?(session: SessionLease): Promise<{ id: string; hash: string } | null>;
  retire?(session: SessionLease, id: string, hash: string): Promise<boolean>;
}
