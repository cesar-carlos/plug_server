import type { ManagementAttempt } from "../entities/management_attempt.entity";

export interface IManagementAttemptRepository {
  findById(id: string): Promise<ManagementAttempt | null>;
  save(attempt: ManagementAttempt, exclusive?: boolean): Promise<void>;
  deleteExpired(now: Date): Promise<number>;
}
