import { describe, expect, it } from "vitest";

import {
  SOCKET_AUTHORITY_SNAPSHOT_TTL_MS,
  effectiveSocketAuthoritySnapshotTtlMs,
  socketAuthoritySnapshotMatchesJwt,
} from "../../../../../src/presentation/socket/auth/socket_authority_snapshot";

describe("socket authority snapshot", () => {
  it("refuses TTL > 0 for authority-authorizing socket snapshots", () => {
    expect(SOCKET_AUTHORITY_SNAPSHOT_TTL_MS).toBe(0);
    expect(effectiveSocketAuthoritySnapshotTtlMs(0)).toBe(0);
    expect(effectiveSocketAuthoritySnapshotTtlMs(15_000)).toBe(0);
    expect(effectiveSocketAuthoritySnapshotTtlMs(30_000)).toBe(0);
  });

  it("keys the snapshot on credentials_version and authority_version", () => {
    const snap = {
      subjectId: "u1",
      principalType: "user" as const,
      credentialsVersion: 7,
      authorityVersion: 1,
    };
    const jwt = {
      sub: "u1",
      role: "admin",
      tokenType: "access" as const,
      credentials_version: 7,
      authority_version: 1,
    };

    expect(socketAuthoritySnapshotMatchesJwt(snap, jwt)).toBe(true);
    expect(socketAuthoritySnapshotMatchesJwt(snap, { ...jwt, credentials_version: 8 })).toBe(false);
    expect(socketAuthoritySnapshotMatchesJwt(snap, { ...jwt, authority_version: 2 })).toBe(false);
  });
});
