import { conflict } from "../../shared/errors/http_errors";
import type { ManagementAttempt } from "../../domain/entities/management_attempt.entity";
import type { IManagementAttemptRepository } from "../../domain/repositories/management_attempt.repository.interface";

const pendingUniquenessKey = (attempt: ManagementAttempt): string =>
  [
    attempt.principalType,
    attempt.userId ?? "",
    attempt.clientId ?? "",
    attempt.action,
    attempt.targetType,
    attempt.targetId ?? "",
    attempt.contentHash,
  ].join("\0");

export class InMemoryManagementAttemptRepository implements IManagementAttemptRepository {
  private readonly store = new Map<string, ManagementAttempt>();

  async findById(id: string): Promise<ManagementAttempt | null> {
    return this.store.get(id) ?? null;
  }

  async save(attempt: ManagementAttempt, exclusive = false): Promise<void> {
    const existing = this.store.get(attempt.id);
    if (existing && existing.action !== attempt.action) {
      throw conflict("Management attempt already exists for a different action");
    }
    if (existing && existing.contentHash !== attempt.contentHash) {
      throw conflict("Management attempt content does not match");
    }
    if (existing) {
      if (exclusive) throw conflict("Management attempt already exists");
      return;
    }
    if (attempt.status === "pending") {
      const key = pendingUniquenessKey(attempt);
      for (const row of this.store.values()) {
        if (row.status === "pending" && pendingUniquenessKey(row) === key) {
          throw conflict("Management attempt already exists");
        }
      }
    }
    this.store.set(attempt.id, attempt);
  }

  async deleteExpired(now: Date): Promise<number> {
    let removed = 0;
    for (const [id, attempt] of this.store) {
      if (attempt.expiresAt !== undefined && attempt.expiresAt.getTime() <= now.getTime()) {
        this.store.delete(id);
        removed += 1;
      }
    }
    return removed;
  }
}
