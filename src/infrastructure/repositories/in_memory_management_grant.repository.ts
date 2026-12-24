import {
  ManagementGrant,
  type ManagementNotificationIntent,
} from "../../domain/entities/management_grant.entity";
import type { ManagementPrincipalType } from "../../domain/entities/account_status_revision.entity";
import type {
  IManagementGrantRepository,
  IManagementNotificationIntentRepository,
} from "../../domain/repositories/management_grant.repository.interface";
import { conflict } from "../../shared/errors/http_errors";

export class InMemoryManagementGrantRepository implements IManagementGrantRepository {
  private readonly store = new Map<string, ManagementGrant>();

  async findById(id: string): Promise<ManagementGrant | null> {
    return this.store.get(id) ?? null;
  }

  async findByAttemptId(attemptId: string): Promise<ManagementGrant | null> {
    for (const row of this.store.values()) if (row.issue?.attemptId === attemptId) return row;
    return null;
  }
  async findActiveByProofHash(proofHash: string): Promise<ManagementGrant | null> {
    for (const grant of this.store.values()) {
      if (grant.proofHash === proofHash && grant.revokedAt === null) {
        return grant;
      }
    }
    return null;
  }

  async listByPrincipal(
    principalType: ManagementPrincipalType,
    principalId: string,
  ): Promise<readonly ManagementGrant[]> {
    return [...this.store.values()].filter((grant) =>
      principalType === "user" ? grant.userId === principalId : grant.clientId === principalId,
    );
  }

  async save(grant: ManagementGrant): Promise<void> {
    if (grant.issue) {
      for (const row of this.store.values()) {
        if (row.issue?.attemptId === grant.issue.attemptId)
          throw conflict("Grant attempt already used");
      }
    }
    if (grant.revokedAt === null) {
      const key = grant.proofHash;
      for (const existing of this.store.values()) {
        if (existing.id === grant.id || existing.revokedAt !== null) {
          continue;
        }
        if (existing.proofHash === key) {
          throw conflict("Management grant proof already exists");
        }
      }
    }
    this.store.set(grant.id, grant);
  }

  async revoke(
    grantId: string,
    _actorUserId: string | undefined,
    at: Date,
  ): Promise<ManagementGrant | null> {
    const existing = this.store.get(grantId);
    if (!existing) {
      return null;
    }
    if (existing.revokedAt !== null) {
      return existing;
    }
    const revoked = new ManagementGrant({
      ...existing,
      revokedAt: at,
    });
    this.store.set(grantId, revoked);
    return revoked;
  }
}

export class InMemoryManagementNotificationIntentRepository implements IManagementNotificationIntentRepository {
  private readonly store = new Map<string, ManagementNotificationIntent>();

  async findByTransitionKey(transitionKey: string): Promise<ManagementNotificationIntent | null> {
    for (const intent of this.store.values()) {
      if (intent.transitionKey === transitionKey) {
        return intent;
      }
    }
    return null;
  }

  async save(intent: ManagementNotificationIntent): Promise<void> {
    const existing = await this.findByTransitionKey(intent.transitionKey);
    if (existing) {
      return;
    }
    this.store.set(intent.id, intent);
  }

  async deleteExpired(now: Date): Promise<number> {
    let removed = 0;
    for (const [id, intent] of this.store) {
      if (intent.expiresAt !== undefined && intent.expiresAt.getTime() <= now.getTime()) {
        this.store.delete(id);
        removed += 1;
      }
    }
    return removed;
  }
}
