export interface AgentHubPresenceRecord {
  readonly hubInstanceId: string;
  readonly socketId: string;
  readonly connectedAtMs: number;
  readonly lastSeenAtMs: number;
}

export interface AgentHubPresenceRoute {
  readonly hubInstanceId: string;
}

export interface AgentHubPresencePort {
  readonly isEnabled: boolean;
  upsert(
    agentId: string,
    record: Omit<AgentHubPresenceRecord, "lastSeenAtMs"> & { readonly lastSeenAtMs?: number },
  ): Promise<void>;
  touch(agentId: string): Promise<void>;
  removeIfSocketMatches(agentId: string, socketId: string): Promise<void>;
  /** Clears presence when it still names this hub but the socket is gone (stale route). */
  removeIfHubInstanceMatches(agentId: string, hubInstanceId: string): Promise<void>;
  /** Dispatch must distinguish an absent key from a failed lookup or corrupt record. */
  resolveRoute(agentId: string, mode?: "dispatch"): Promise<AgentHubPresenceRoute | null>;
  /** Strict refresh admission; infrastructure errors propagate to the caller. */
  resolveRoutesStrict?(
    agentIds: readonly string[],
  ): Promise<ReadonlyMap<string, AgentHubPresenceRoute>>;
  resolveRoutes(agentIds: readonly string[]): Promise<ReadonlyMap<string, AgentHubPresenceRoute>>;
}
