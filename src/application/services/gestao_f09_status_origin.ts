import type { UserRole, UserStatus } from "../../domain/entities/user.entity";

export type GestaoF09BlockOriginStatus = UserStatus | "unknown";

export interface GestaoF09BlockOrigin {
  readonly fromStatus: GestaoF09BlockOriginStatus;
  readonly actorUserId: string | null;
  readonly actorRole: UserRole | null;
  readonly recordedAtMs: number;
}

/**
 * Process-local H01 history for F09. Not Prisma (H01 reserved) and not two replicas.
 */
const origins = new Map<string, GestaoF09BlockOrigin>();

export const rememberBlockOrigin = (
  userId: string,
  fromStatus: UserStatus,
  actorUserId: string | null,
  actorRole: UserRole | null,
): void => {
  origins.set(userId, {
    fromStatus,
    actorUserId,
    actorRole,
    recordedAtMs: Date.now(),
  });
};

export const readBlockOrigin = (userId: string): GestaoF09BlockOrigin | undefined =>
  origins.get(userId);

export const clearBlockOrigin = (userId: string): void => {
  origins.delete(userId);
};

export const resetGestaoF09BlockOrigins = (): void => {
  origins.clear();
};

export const classifyReactivation = (
  origin: GestaoF09BlockOrigin | undefined,
): "ok" | "pending_origin" | "rejected_origin" | "unknown_origin" => {
  const from = origin?.fromStatus ?? "unknown";
  if (from === "pending") {
    return "pending_origin";
  }
  if (from === "rejected") {
    return "rejected_origin";
  }
  if (from !== "active") {
    return "unknown_origin";
  }
  return "ok";
};
