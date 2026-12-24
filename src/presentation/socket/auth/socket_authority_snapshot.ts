import type { JwtAccessPayload } from "../../../shared/utils/jwt";

/**
 * Per-socket snapshots that authorize an active account, agent access or
 * management never reuse a positive TTL. Block and role-loss bump
 * `authority_version` without rotating `credentials_version`; invalidation is
 * in-process, so a warm replica would otherwise keep serving the revoked
 * grant until the window elapsed.
 */
export const SOCKET_AUTHORITY_SNAPSHOT_TTL_MS = 0 as const;

export interface SocketAuthoritySnapshotKey {
  readonly subjectId: string;
  readonly principalType: "user" | "client";
  readonly credentialsVersion: number | undefined;
  readonly authorityVersion: number | undefined;
}

export const effectiveSocketAuthoritySnapshotTtlMs = (_configuredTtlMs: number): number =>
  SOCKET_AUTHORITY_SNAPSHOT_TTL_MS;

export const resolveSocketPrincipalType = (
  user: JwtAccessPayload,
): SocketAuthoritySnapshotKey["principalType"] =>
  user.principal_type === "client" ? "client" : "user";

export const socketAuthoritySnapshotMatchesJwt = (
  snap: SocketAuthoritySnapshotKey,
  user: JwtAccessPayload,
): boolean =>
  snap.subjectId === user.sub &&
  snap.principalType === resolveSocketPrincipalType(user) &&
  snap.credentialsVersion === user.credentials_version &&
  snap.authorityVersion === user.authority_version;
