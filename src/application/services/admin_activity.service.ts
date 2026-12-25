import type { DirectoryActor } from "../../domain/ports/admin_directory.port";
import type { AdminActivityStore, ActivityPage } from "../../domain/ports/admin_activity.port";
import { conflict, serviceUnavailable } from "../../shared/errors/http_errors";
export class AdminActivityService {
  constructor(private readonly store?: AdminActivityStore) {}
  async list(
    actor: DirectoryActor,
    kind: "audit" | "devices",
    query: ActivityPage,
  ): Promise<Awaited<ReturnType<AdminActivityStore["list"]>> & { page: number; pageSize: number }> {
    if (!this.store) throw serviceUnavailable();
    const { items, total } = await this.store.list(actor, kind, query);
    return { items, total, page: query.page, pageSize: query.pageSize };
  }
  async revoke(
    actor: DirectoryActor,
    installationId: string,
    clientId: string,
    revision: string,
  ): Promise<void> {
    if (!this.store) throw serviceUnavailable();
    if (!(await this.store.revoke(actor, installationId, clientId, new Date(revision))))
      throw conflict("Subscription changed");
  }
}
