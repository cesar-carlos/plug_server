import type { DirectoryActor } from "./admin_directory.port";
export const channels = ["powerbi", "excel", "mcp", "external_api"] as const;
export type Channel = (typeof channels)[number];
export const templates = ["vendas-v1", "estoque-v1"] as const;
export type Template = (typeof templates)[number];
export interface DatasetSource {
  readonly database: string;
  readonly identityHash: string;
  readonly dialect: "sybase" | "mssql" | "postgres";
}
interface Binding {
  readonly datasetId: string;
  readonly agentId: string;
  readonly revision: number;
}
export type DatasetChange = Binding &
  (
    | ({ kind: "register"; template: Template } & DatasetSource)
    | { kind: "enable"; enabled: boolean }
    | { kind: "publish"; channel: Channel; enabled: boolean }
    | { kind: "grant"; credentialId: string; company: number; branch: number }
    | { kind: "revoke"; credentialId: string }
  );
export interface DatasetState extends Binding {
  readonly enabled: boolean;
  readonly integrations: readonly string[];
  readonly template: string;
}
export interface ReadGrant extends DatasetSource {
  readonly datasetId: string;
  readonly template: Template;
  readonly clientId: string;
  readonly ownerId: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly channel: Channel;
  readonly generation: string;
  readonly company: number;
  readonly branch: number;
  readonly published: boolean;
}
export type DatasetTarget = Pick<ReadGrant, "agentId" | "datasetId">;
export interface IssuedKey {
  hash: string;
  expiresAt: Date;
}
export type CredentialChange =
  | { kind: "issue"; clientId: string; channel: Channel }
  | { kind: "withdraw"; credentialId: string };
export interface DatasetRepository {
  credential(actor: DirectoryActor, input: CredentialChange, key?: IssuedKey): Promise<string>;
  state(actor: DirectoryActor, agentId: string, datasetId: string): Promise<DatasetState>;
  change(actor: DirectoryActor, input: DatasetChange): Promise<DatasetState>;
  resolve(hash: string, target?: DatasetTarget): Promise<ReadGrant[]>;
}
