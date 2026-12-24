import { AccountStatusRevision } from "../entities/account_status_revision.entity";
import type { User, UserRole } from "../entities/user.entity";
import {
  blockUserAccount,
  changeUserRole,
  reactivateUserAccount,
} from "../policies/account_authority.policy";
import type { IAccountStatusRevisionRepository } from "../repositories/account_status_revision.repository.interface";
import type { IRefreshTokenRepository } from "../repositories/refresh_token.repository.interface";
import type { IUserRepository } from "../repositories/user.repository.interface";
import { conflict, forbidden, notFound } from "../../shared/errors/http_errors";
import { incrementAdminUserStatusSet } from "../../shared/metrics/auth_account.metrics";
import { type Result, ok, err } from "../../shared/errors/result";

export interface AdminSetUserStatusInput {
  readonly targetUserId: string;
  readonly expectedAuthorityVersion?: string;
  /** Block any account, or unblock only from `blocked` (reactivate). */
  readonly status: "active" | "blocked";
  readonly actorUserId?: string;
}

export interface AdminSetUserRoleInput {
  readonly targetUserId: string;
  readonly role: UserRole;
  readonly actorUserId?: string;
}

export class AdminSetUserStatusUseCase {
  constructor(
    private readonly userRepository: IUserRepository,
    private readonly refreshTokenRepository: IRefreshTokenRepository,
    private readonly revisionRepository: IAccountStatusRevisionRepository,
  ) {}

  async execute(input: AdminSetUserStatusInput): Promise<Result<User>> {
    if (input.actorUserId !== undefined) {
      const actor = await this.userRepository.findById(input.actorUserId);
      if (actor?.role !== "admin" || actor.status !== "active") {
        return err(forbidden("Current administrator required"));
      }
    }
    const user = await this.userRepository.findById(input.targetUserId);
    if (!user) {
      return err(notFound("User"));
    }

    if (
      input.expectedAuthorityVersion !== undefined &&
      input.expectedAuthorityVersion !== String(user.authorityVersion)
    )
      return err(conflict("User version changed"));
    if (input.status === "blocked") {
      const blocked = blockUserAccount(user);
      if (!blocked.ok) {
        return blocked;
      }
      if (blocked.value === user && user.status === "blocked") {
        return ok(user);
      }
      await this.persistAuthorityChange(user, blocked.value, "block", input.actorUserId, true);
      incrementAdminUserStatusSet();
      return ok(blocked.value);
    }

    const active = reactivateUserAccount(user);
    if (!active.ok) {
      return active;
    }
    await this.persistAuthorityChange(user, active.value, "reactivate", input.actorUserId, false);
    incrementAdminUserStatusSet();
    return ok(active.value);
  }

  async setRole(input: AdminSetUserRoleInput): Promise<Result<User>> {
    if (input.actorUserId !== undefined) {
      const actor = await this.userRepository.findById(input.actorUserId);
      if (actor?.role !== "admin" || actor.status !== "active") {
        return err(forbidden("Current administrator required"));
      }
    }
    const user = await this.userRepository.findById(input.targetUserId);
    if (!user) {
      return err(notFound("User"));
    }
    const next = changeUserRole(user, input.role);
    if (!next.ok) {
      return next;
    }
    if (next.value.role === user.role && next.value.authorityVersion === user.authorityVersion) {
      return ok(user);
    }
    await this.persistAuthorityChange(user, next.value, "role_change", input.actorUserId, true);
    return ok(next.value);
  }

  private async persistAuthorityChange(
    previous: User,
    next: User,
    reason: "block" | "reactivate" | "role_change",
    actorUserId: string | undefined,
    revokeRefresh: boolean,
  ): Promise<void> {
    if (revokeRefresh) {
      await this.refreshTokenRepository.revokeAllForUser(previous.id);
    }
    if (this.userRepository.saveAuthorityChange) {
      if (!(await this.userRepository.saveAuthorityChange(previous, next)))
        throw conflict("User version changed");
    } else await this.userRepository.save(next);
    await this.revisionRepository.append(
      AccountStatusRevision.create({
        principalType: "user",
        userId: next.id,
        fromStatus: previous.status,
        toStatus: next.status,
        authorityVersion: next.authorityVersion,
        reason,
        ...(previous.blockedFromStatus !== undefined || next.blockedFromStatus !== undefined
          ? { blockedFromStatus: next.blockedFromStatus ?? previous.blockedFromStatus }
          : {}),
        ...(actorUserId !== undefined ? { actorUserId } : {}),
      }),
    );
  }
}
