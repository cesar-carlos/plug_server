import type { AccountStatusRevision } from "../entities/account_status_revision.entity";
import type { ManagementPrincipalType } from "../entities/account_status_revision.entity";

export interface IAccountStatusRevisionRepository {
  append(revision: AccountStatusRevision): Promise<void>;
  listByPrincipal(
    principalType: ManagementPrincipalType,
    principalId: string,
  ): Promise<readonly AccountStatusRevision[]>;
}
