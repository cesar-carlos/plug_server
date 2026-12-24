import { describe, expect, it } from "vitest";

import { Client } from "../../../../src/domain/entities/client.entity";
import { User } from "../../../../src/domain/entities/user.entity";
import {
  assertAgentOwner,
  assertAuthorityVersion,
  assertClientManager,
  assertManagementChannel,
  blockUserAccount,
  changeUserRole,
  isCurrentAdminRole,
  reactivateClientAccount,
  reactivateUserAccount,
} from "../../../../src/domain/policies/account_authority.policy";

describe("account authority policy", () => {
  it("treats missing JWT authority version as 1 and rejects a bumped fence", () => {
    expect(assertAuthorityVersion(1, undefined).ok).toBe(true);
    expect(assertAuthorityVersion(2, undefined).ok).toBe(false);
    expect(assertAuthorityVersion(2, 1).ok).toBe(false);
    expect(assertAuthorityVersion(2, 2).ok).toBe(true);
  });

  it("blocks and reactivates only previously approved accounts", () => {
    const active = User.create({
      email: "a@test.com",
      passwordHash: "h",
      role: "admin",
      status: "active",
    });
    const blocked = blockUserAccount(active);
    expect(blocked.ok).toBe(true);
    if (!blocked.ok) {
      return;
    }
    expect(blocked.value.status).toBe("blocked");
    expect(blocked.value.blockedFromStatus).toBe("active");
    expect(blocked.value.authorityVersion).toBe(2);
    expect(blocked.value.role).toBe("admin");

    const restored = reactivateUserAccount(blocked.value);
    expect(restored.ok).toBe(true);
    if (restored.ok) {
      expect(restored.value.status).toBe("active");
      expect(restored.value.blockedFromStatus).toBeUndefined();
      expect(restored.value.authorityVersion).toBe(3);
    }

    const pendingBlocked = User.create({
      email: "p@test.com",
      passwordHash: "h",
      role: "user",
      status: "pending",
    });
    const blockedPending = blockUserAccount(pendingBlocked);
    expect(blockedPending.ok).toBe(true);
    if (blockedPending.ok) {
      expect(reactivateUserAccount(blockedPending.value).ok).toBe(false);
    }
  });

  it("separates client manager from agent owner", () => {
    expect(assertClientManager("manager-1", "manager-1").ok).toBe(true);
    expect(assertClientManager("manager-1", "other").ok).toBe(false);
    expect(assertAgentOwner("owner-1", "owner-1").ok).toBe(true);
    expect(assertAgentOwner("owner-1", "manager-1").ok).toBe(false);
    expect(assertAgentOwner("owner-1", null).ok).toBe(false);
  });

  it("keeps management proof out of the data channel", () => {
    expect(assertManagementChannel({}).ok).toBe(true);
    expect(assertManagementChannel({ principalType: "user" }).ok).toBe(true);
    expect(assertManagementChannel({ principalType: "client" }).ok).toBe(false);
    expect(assertManagementChannel({ agentId: "agent-1" }).ok).toBe(false);
    expect(isCurrentAdminRole("admin")).toBe(true);
    expect(isCurrentAdminRole("user")).toBe(false);
  });

  it("bumps authority on role loss without changing status", () => {
    const admin = User.create({
      email: "admin@test.com",
      passwordHash: "h",
      role: "admin",
      status: "active",
    });
    const demoted = changeUserRole(admin, "user");
    expect(demoted.ok).toBe(true);
    if (demoted.ok) {
      expect(demoted.value.role).toBe("user");
      expect(demoted.value.status).toBe("active");
      expect(demoted.value.authorityVersion).toBe(2);
    }
  });

  it("does not reactivate a client blocked from pending", () => {
    const client = Client.create({
      userId: "owner",
      email: "c@test.com",
      passwordHash: "h",
      name: "Filial",
      lastName: "Sul",
      status: "pending",
    });
    const blocked = client.withStatus("blocked", {
      authorityVersion: 2,
      blockedFromStatus: "pending",
    });
    expect(reactivateClientAccount(blocked).ok).toBe(false);
  });
});
