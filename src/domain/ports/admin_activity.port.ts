import type { DirectoryActor } from "./admin_directory.port";
export type ActivityPage = { page: number; pageSize: number; search?: string };
export type ActivityRow = {
  id: string;
  label: string;
  status: string;
  revision: string;
  ownerId?: string;
  agentId?: string;
};
export interface AdminActivityStore {
  list(
    actor: DirectoryActor,
    kind: "audit" | "devices",
    query: ActivityPage,
  ): Promise<{ items: ActivityRow[]; total: number }>;
  revoke(
    actor: DirectoryActor,
    installationId: string,
    clientId: string,
    updatedAt: Date,
  ): Promise<boolean>;
}
