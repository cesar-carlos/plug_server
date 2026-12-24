import type { Client, ClientStatus } from "../entities/client.entity";
import { User, type UserRole, type UserStatus } from "../entities/user.entity";
import { badRequest, conflict, forbidden, invalidToken } from "../../shared/errors/http_errors";
import { type Result, err, ok } from "../../shared/errors/result";

export type AccountLifecycleStatus = UserStatus;

const bump = (version: number): number => version + 1;

export const assertAuthorityVersion = (
  persistedVersion: number,
  tokenVersion: number | undefined,
): Result<void> => {
  const claimed = tokenVersion ?? 1;
  if (persistedVersion !== claimed) {
    return err(invalidToken("Invalid or expired access token"));
  }
  return ok(undefined);
};

export const isCurrentAdminRole = (role: string | undefined): boolean => role === "admin";

export const blockUserAccount = (user: User): Result<User> => {
  if (user.status === "blocked") {
    return ok(user);
  }
  return ok(
    user.withStatus("blocked", {
      authorityVersion: bump(user.authorityVersion),
      blockedFromStatus: user.status,
    }),
  );
};

export const reactivateUserAccount = (user: User): Result<User> => {
  if (user.status !== "blocked") {
    return err(
      badRequest(
        "Only blocked accounts can be reactivated via this endpoint; use registration approval for pending users",
      ),
    );
  }
  if (user.blockedFromStatus !== "active") {
    return err(conflict("Reactivation requires a previously approved account"));
  }
  return ok(
    user.withStatus("active", {
      authorityVersion: bump(user.authorityVersion),
      blockedFromStatus: null,
    }),
  );
};

export const changeUserRole = (user: User, role: UserRole): Result<User> => {
  if (user.status === "blocked") {
    return err(forbidden("Account is blocked"));
  }
  if (user.role === role) {
    return ok(user);
  }
  return ok(
    User.copy(user, {
      role,
      authorityVersion: bump(user.authorityVersion),
    }),
  );
};

export const blockClientAccount = (client: Client): Result<Client> => {
  if (client.status === "blocked") {
    return ok(client);
  }
  return ok(
    client.withStatus("blocked", {
      authorityVersion: bump(client.authorityVersion),
      blockedFromStatus: client.status,
    }),
  );
};

export const reactivateClientAccount = (client: Client): Result<Client> => {
  if (client.status !== "blocked") {
    return err(badRequest("Managed client status must be active or blocked"));
  }
  if (client.blockedFromStatus !== "active") {
    return err(conflict("Reactivation requires a previously approved account"));
  }
  return ok(
    client.withStatus("active", {
      authorityVersion: bump(client.authorityVersion),
      blockedFromStatus: null,
    }),
  );
};

export const assertClientManager = (managerUserId: string, clientUserId: string): Result<void> => {
  if (managerUserId !== clientUserId) {
    return err(forbidden("Insufficient permissions"));
  }
  return ok(undefined);
};

export const assertAgentOwner = (
  ownerUserId: string,
  identityUserId: string | null,
): Result<void> => {
  if (identityUserId === null || identityUserId !== ownerUserId) {
    return err(forbidden("Insufficient permissions"));
  }
  return ok(undefined);
};

export type ChannelKind = "management" | "data";

/** Agent-bound tokens are the data/installation channel and never carry management authority. */
export const assertManagementChannel = (input: {
  readonly principalType?: "user" | "client";
  readonly agentId?: string;
}): Result<void> => {
  if (input.principalType === "client" || typeof input.agentId === "string") {
    return err(forbidden("Insufficient permissions"));
  }
  return ok(undefined);
};

export const lifecycleStatusOf = (status: UserStatus | ClientStatus): AccountLifecycleStatus =>
  status;
