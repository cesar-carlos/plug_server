export interface DirectoryQuery {
  readonly kind: "users" | "clients" | "registrations" | "agents";
  readonly page: number;
  readonly pageSize: number;
  readonly search?: string | undefined;
}
export interface DirectoryItem {
  readonly id: string;
  readonly label: string;
  readonly status: string;
  readonly revision: string;
  readonly ownerId?: string;
}
export interface DirectoryPage {
  readonly items: readonly DirectoryItem[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}
export interface DirectoryActor {
  readonly id: string;
  readonly requestId?: string | undefined;
  readonly authorityVersion: number;
  readonly credentialsVersion: number;
}
export interface RegistrationDecision {
  readonly userId: string;
  readonly revision: string;
  readonly decision: "approve" | "reject";
}
export type AgentChange = { agentId: string; revision: string } & (
  { kind: "transfer"; newOwnerId: string } | { kind: "reactivate" }
);
export interface AdminDirectory {
  list(actor: DirectoryActor, query: DirectoryQuery): Promise<DirectoryPage>;
  decide(actor: DirectoryActor, input: RegistrationDecision): Promise<{ email: string }>;
  change(actor: DirectoryActor, input: AgentChange): Promise<readonly string[]>;
}
