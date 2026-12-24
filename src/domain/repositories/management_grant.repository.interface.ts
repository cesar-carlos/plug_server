import type { ManagementGrant } from "../entities/management_grant.entity";
import type { ManagementNotificationIntent } from "../entities/management_grant.entity";
import type { ManagementPrincipalType } from "../entities/account_status_revision.entity";

export interface IManagementGrantRepository {
  findByAttemptId(attemptId: string): Promise<ManagementGrant | null>;
  findById(id: string): Promise<ManagementGrant | null>;
  findActiveByProofHash(proofHash: string): Promise<ManagementGrant | null>;
  listByPrincipal(
    principalType: ManagementPrincipalType,
    principalId: string,
  ): Promise<readonly ManagementGrant[]>;
  save(grant: ManagementGrant): Promise<void>;
  revoke(
    grantId: string,
    actorUserId: string | undefined,
    at: Date,
  ): Promise<ManagementGrant | null>;
}

export interface IManagementNotificationIntentRepository {
  findByTransitionKey(transitionKey: string): Promise<ManagementNotificationIntent | null>;
  save(intent: ManagementNotificationIntent): Promise<void>;
  deleteExpired(now: Date): Promise<number>;
}
