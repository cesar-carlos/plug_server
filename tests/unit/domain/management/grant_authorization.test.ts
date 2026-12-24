import { describe, expect, it } from "vitest";

import {
  filterItemsByGrantAgents,
  grantAllowsAction,
  grantAllowsAgentRequest,
  mixedAgentBatch,
  paginateAfterFilter,
  permissionsContainedBy,
} from "../../../../src/domain/management/grant_authorization";

const now = new Date("2026-12-22T21:00:00.000Z");
const future = new Date("2027-01-22T21:00:00.000Z");

describe("H03 grant authorization", () => {
  it("lets Matriz request a new id and keeps Sul on the selected agent", () => {
    const matriz = {
      actions: ["consultar", "primeiro_pedido_novo_id"],
      agentIds: [] as string[],
    };
    const sul = {
      actions: ["consultar", "primeiro_pedido_selecionados"],
      agentIds: ["agent-a"],
    };
    expect(
      grantAllowsAgentRequest({
        grant: matriz,
        action: "primeiro_pedido_novo_id",
        agentIds: ["agent-new"],
      }),
    ).toBe(true);
    expect(
      grantAllowsAgentRequest({
        grant: sul,
        action: "primeiro_pedido_selecionados",
        agentIds: ["agent-a"],
      }),
    ).toBe(true);
    expect(
      grantAllowsAgentRequest({
        grant: sul,
        action: "primeiro_pedido_selecionados",
        agentIds: ["agent-b"],
      }),
    ).toBe(false);
    expect(
      grantAllowsAgentRequest({
        grant: sul,
        action: "primeiro_pedido_novo_id",
        agentIds: ["agent-new"],
      }),
    ).toBe(false);
  });

  it("rejects mixing selected and new agent ids in one batch", () => {
    expect(
      mixedAgentBatch({
        selectedAgentIds: ["agent-a"],
        requestedAgentIds: ["agent-a", "agent-new"],
      }),
    ).toBe(true);
  });

  it("treats omission as zero and keeps consultar off expired grants", () => {
    expect(
      grantAllowsAction({
        grant: { actions: [], agentIds: ["agent-a"] },
        action: "consultar",
        agentId: "agent-a",
        now,
        expiresAt: future,
      }),
    ).toBe(false);
    expect(
      grantAllowsAction({
        grant: { actions: ["consultar"], agentIds: ["agent-a"] },
        action: "consultar",
        agentId: "agent-a",
        now,
        expiresAt: now,
      }),
    ).toBe(false);
  });

  it("lets a child only restrict the originator ceiling", () => {
    const parent = {
      actions: ["consultar", "primeiro_pedido_selecionados", "primeiro_pedido_novo_id"],
      agentIds: ["agent-a", "agent-b"],
    };
    expect(permissionsContainedBy({ actions: ["consultar"], agentIds: ["agent-a"] }, parent)).toBe(
      true,
    );
    expect(
      permissionsContainedBy({ actions: ["consultar", "reenviar"], agentIds: ["agent-a"] }, parent),
    ).toBe(false);
  });

  it("filters agents before pagination so totals ignore unauthorized rows", () => {
    const filtered = filterItemsByGrantAgents({
      items: [{ agentId: "agent-a" }, { agentId: "agent-b" }, { agentId: "agent-c" }],
      agentIdOf: (item) => item.agentId,
      grant: { actions: ["consultar"], agentIds: ["agent-a", "agent-c"] },
    });
    const page = paginateAfterFilter({ items: filtered, offset: 0, limit: 1 });
    expect(page.total).toBe(2);
    expect(page.items).toEqual([{ agentId: "agent-a" }]);
  });
});
