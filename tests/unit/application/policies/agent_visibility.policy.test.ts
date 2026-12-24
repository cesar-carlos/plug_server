import { describe, expect, it } from "vitest";

import {
  canReadAgentByLink,
  defaultAgentListAuthorization,
  isCurrentAdmin,
  resolveAgentListAuthorization,
  resolveVisibleAgentIds,
} from "../../../../src/application/policies/agent_visibility.policy";

const user = (
  role: string,
  sub = "user-1",
): { sub: string; currentRole: string; tokenType: "access" } => ({
  sub,
  currentRole: role,
  tokenType: "access",
});

describe("F03 agent visibility (H020–H023)", () => {
  it("keeps /me-style personal default for owners and global default for Admin", () => {
    expect(defaultAgentListAuthorization(user("user"))).toBe("personal");
    expect(defaultAgentListAuthorization(user("admin"))).toBe("global");
    expect(isCurrentAdmin(user("admin"))).toBe(true);
    expect(isCurrentAdmin(user("user"))).toBe(false);
  });

  it("refuses global scope for a non-admin and honors personal for Admin", () => {
    expect(resolveAgentListAuthorization(user("user"), "global")).toBeNull();
    expect(resolveAgentListAuthorization(user("admin"), "personal")).toBe("personal");
    expect(resolveAgentListAuthorization(user("admin"), "global")).toBe("global");
    expect(resolveAgentListAuthorization(user("user"), undefined)).toBe("personal");
  });

  it("does not expand visible ids for Admin in personal mode", async () => {
    const owned = await resolveVisibleAgentIds(
      user("admin"),
      async () => ["agent-own"],
      "personal",
    );
    expect(owned).toEqual(["agent-own"]);

    const global = await resolveVisibleAgentIds(user("admin"), async () => ["agent-own"]);
    expect(global).toBeUndefined();
  });

  it("does not let Admin personal mode read an unlinked agent", async () => {
    const linked = await canReadAgentByLink(
      user("admin"),
      "agent-own",
      async (_userId, agentId) => agentId === "agent-own",
      "personal",
    );
    const foreign = await canReadAgentByLink(
      user("admin"),
      "agent-other",
      async (_userId, agentId) => agentId === "agent-own",
      "personal",
    );
    expect(linked).toBe(true);
    expect(foreign).toBe(false);
  });
});
