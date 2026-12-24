import { describe, expect, it } from "vitest";

import { ClientAgentAccessRequest } from "../../../../src/domain/entities/client_agent_access_request.entity";
import {
  eligibleActionsForPedido,
  openNewAccessRound,
  resolveLegacyAccessRequestId,
  selectedRoundStillPending,
  tokenMatchesCurrentRound,
} from "../../../../src/domain/management/access_cycle";

describe("H02 access cycle domain", () => {
  it("maps a legacy requestId to the round when it equals publicRef", () => {
    const request = ClientAgentAccessRequest.create({
      clientId: "client-1",
      agentId: "agent-1",
    });
    const resolved = resolveLegacyAccessRequestId({
      requestId: request.id,
      byId: request,
      byPublicRef: null,
    });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.request.roundId).toBe(request.roundId);
    }
  });

  it("conflicts when the internal id is used after a new round without publicRef proof", () => {
    const first = ClientAgentAccessRequest.create({
      clientId: "client-1",
      agentId: "agent-1",
    });
    const reopened = openNewAccessRound(first, { retryCount: 1 });
    const resolved = resolveLegacyAccessRequestId({
      requestId: first.id,
      byId: reopened,
      byPublicRef: null,
    });
    expect(resolved).toEqual({ ok: false, reason: "conflict" });
  });

  it("accepts the immutable publicRef of the current round", () => {
    const first = ClientAgentAccessRequest.create({
      clientId: "client-1",
      agentId: "agent-1",
    });
    const reopened = openNewAccessRound(first, { retryCount: 1 });
    const resolved = resolveLegacyAccessRequestId({
      requestId: reopened.publicRef,
      byId: reopened,
      byPublicRef: reopened,
    });
    expect(resolved.ok).toBe(true);
  });

  it("accepts the durable id when the caller proves the expected revision", () => {
    const first = ClientAgentAccessRequest.create({
      clientId: "client-1",
      agentId: "agent-1",
    });
    const reopened = openNewAccessRound(first, { retryCount: 1 });
    const resolved = resolveLegacyAccessRequestId({
      requestId: first.id,
      byId: reopened,
      byPublicRef: null,
      expectedRevision: reopened.revision,
    });
    expect(resolved.ok).toBe(true);
  });

  it("lists owner decide and client acompanhar on a pending pedido", () => {
    expect(
      eligibleActionsForPedido({ estado: "pending", viewer: "owner", debounced: false }),
    ).toEqual(["decidir", "conferir"]);
    expect(
      eligibleActionsForPedido({ estado: "pending", viewer: "client", debounced: true }),
    ).toEqual(["acompanhar"]);
  });

  it("does not expire a selected round after a later decision or reopen", () => {
    const selected = { requestId: "req-1", roundId: "round-a" };
    expect(
      selectedRoundStillPending(selected, {
        id: "req-1",
        roundId: "round-a",
        status: "approved",
      }),
    ).toBe(false);
    expect(
      selectedRoundStillPending(selected, {
        id: "req-1",
        roundId: "round-b",
        status: "pending",
      }),
    ).toBe(false);
    expect(
      selectedRoundStillPending(selected, {
        id: "req-1",
        roundId: "round-a",
        status: "pending",
      }),
    ).toBe(true);
  });

  it("does not treat an old token as the current round", () => {
    expect(tokenMatchesCurrentRound("round-old", "round-new")).toBe(false);
    expect(tokenMatchesCurrentRound(undefined, "round-new")).toBe(false);
    expect(tokenMatchesCurrentRound("round-new", "round-new")).toBe(true);
  });
});
