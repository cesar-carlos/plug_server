import type { AccountStatusRevision } from "../../domain/entities/account_status_revision.entity";
import type { ManagementPrincipalType } from "../../domain/entities/account_status_revision.entity";
import type { IAccountStatusRevisionRepository } from "../../domain/repositories/account_status_revision.repository.interface";

export class InMemoryAccountStatusRevisionRepository implements IAccountStatusRevisionRepository {
  private readonly store: AccountStatusRevision[] = [];

  async append(revision: AccountStatusRevision): Promise<void> {
    this.store.push(revision);
  }

  async listByPrincipal(
    principalType: ManagementPrincipalType,
    principalId: string,
  ): Promise<readonly AccountStatusRevision[]> {
    return this.store.filter((row) =>
      principalType === "user" ? row.userId === principalId : row.clientId === principalId,
    );
  }
}
