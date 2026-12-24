import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { isJwtLike } from "../../../../src/application/management/management_grant_proof";
import {
  ManagementGrantService,
  type ManagementGrantIssueInput,
} from "../../../../src/application/services/management_grant.service";
import type { ManagementPrincipalSnapshot } from "../../../../src/domain/ports/management_principal.port";
import { InMemoryManagementGrantRepository } from "../../../../src/infrastructure/repositories/in_memory_management_grant.repository";
import { InMemoryManagementPrincipalRepository } from "../../../../src/infrastructure/repositories/in_memory_management_principal.repository";

const ORIGIN = "https://mcp.example.test";
const now = new Date("2026-12-22T22:00:00.000-04:00");
const expiresAt = new Date("2027-01-22T22:00:00.000-04:00");

const snapshot = (
  overrides: Partial<ManagementPrincipalSnapshot> &
    Pick<ManagementPrincipalSnapshot, "principalType" | "principalId">,
): ManagementPrincipalSnapshot => ({
  status: "active",
  role: overrides.principalType === "client" ? "client" : "user",
  authorityVersion: 1,
  credentialsUpdatedAt: now,
  ...overrides,
});

const issueInput = (
  overrides: Partial<ManagementGrantIssueInput> &
    Pick<ManagementGrantIssueInput, "principalType" | "principalId" | "profile">,
): ManagementGrantIssueInput => ({
  attemptId: randomUUID(),
  personaId: overrides.profile === "client" ? randomUUID() : null,
  origin: ORIGIN,
  actions: ["consultar"],
  agentIds: [],
  expiresAt,
  authorityVersion: 1,
  credentialsUpdatedAt: now,
  bindingRevision: 2,
  actor: "human_session",
  ...overrides,
});

const setup = (): {
  grants: InMemoryManagementGrantRepository;
  principals: InMemoryManagementPrincipalRepository;
  service: ManagementGrantService;
} => {
  const grants = new InMemoryManagementGrantRepository();
  const principals = new InMemoryManagementPrincipalRepository();
  const service = new ManagementGrantService(grants, principals, new Set([ORIGIN]), () => now);
  return { grants, principals, service };
};

describe("H03 management grant service", () => {
  it("V03: Matriz may request a new id, Sul only the selected agent, Norte only follows", async () => {
    const { service, principals } = setup();
    const matrizId = randomUUID();
    const sulId = randomUUID();
    const norteId = randomUUID();
    const agentA = randomUUID();
    const agentB = randomUUID();
    const agentNew = randomUUID();
    const matrizPersona = randomUUID();
    const sulPersona = randomUUID();
    const nortePersona = randomUUID();
    principals.put(snapshot({ principalType: "client", principalId: matrizId }));
    principals.put(snapshot({ principalType: "client", principalId: sulId }));
    principals.put(snapshot({ principalType: "client", principalId: norteId }));

    const matriz = await service.issue(
      issueInput({
        profile: "client",
        principalType: "client",
        principalId: matrizId,
        personaId: matrizPersona,
        actions: ["consultar", "primeiro_pedido_novo_id"],
        agentIds: [],
      }),
    );
    const sul = await service.issue(
      issueInput({
        profile: "client",
        principalType: "client",
        principalId: sulId,
        personaId: sulPersona,
        actions: ["consultar", "primeiro_pedido_selecionados"],
        agentIds: [agentA],
      }),
    );
    const norte = await service.issue(
      issueInput({
        profile: "client",
        principalType: "client",
        principalId: norteId,
        personaId: nortePersona,
        actions: ["consultar"],
        agentIds: [agentA],
      }),
    );
    expect(matriz.ok && sul.ok && norte.ok).toBe(true);
    if (!matriz.ok || !sul.ok || !norte.ok) {
      return;
    }

    const matrizNew = await service.authorize(
      {
        proof: matriz.value.proof,
        origin: ORIGIN,
        authorityVersion: 1,
        credentialsUpdatedAt: now,
        personaId: matrizPersona,
      },
      {
        action: "primeiro_pedido_novo_id",
        clientId: matrizId,
        agentId: agentNew,
        agentIds: [agentNew],
      },
    );
    expect(matrizNew.ok).toBe(true);

    const sulOutside = await service.authorize(
      {
        proof: sul.value.proof,
        origin: ORIGIN,
        authorityVersion: 1,
        credentialsUpdatedAt: now,
        personaId: sulPersona,
      },
      {
        action: "primeiro_pedido_selecionados",
        clientId: sulId,
        agentId: agentB,
        agentIds: [agentB],
      },
    );
    expect(sulOutside.ok).toBe(false);

    const norteSend = await service.authorize(
      {
        proof: norte.value.proof,
        origin: ORIGIN,
        authorityVersion: 1,
        credentialsUpdatedAt: now,
        personaId: nortePersona,
      },
      {
        action: "primeiro_pedido_selecionados",
        clientId: norteId,
        agentId: agentA,
        agentIds: [agentA],
      },
    );
    expect(norteSend.ok).toBe(false);

    const norteRead = await service.authorize(
      {
        proof: norte.value.proof,
        origin: ORIGIN,
        authorityVersion: 1,
        credentialsUpdatedAt: now,
        personaId: nortePersona,
      },
      { action: "consultar", clientId: norteId, agentId: agentA },
    );
    expect(norteRead.ok).toBe(true);

    const mixedAccount = await service.authorize(
      {
        proof: matriz.value.proof,
        origin: ORIGIN,
        authorityVersion: 1,
        credentialsUpdatedAt: now,
        personaId: matrizPersona,
      },
      {
        action: "primeiro_pedido_novo_id",
        clientId: sulId,
        agentId: agentA,
        agentIds: [agentA],
      },
    );
    expect(mixedAccount.ok).toBe(false);

    const omittedAccount = await service.authorize(
      {
        proof: sul.value.proof,
        origin: ORIGIN,
        authorityVersion: 1,
        credentialsUpdatedAt: now,
        personaId: sulPersona,
      },
      {
        action: "primeiro_pedido_selecionados",
        clientId: null,
        agentId: agentA,
        agentIds: [agentA],
      },
    );
    expect(omittedAccount.ok).toBe(false);
  });

  it("V03: revocation plus a new grant does not restore the old proof", async () => {
    const { service, principals } = setup();
    const clientId = randomUUID();
    const personaId = randomUUID();
    const agentA = randomUUID();
    principals.put(snapshot({ principalType: "client", principalId: clientId }));
    const first = await service.issue(
      issueInput({
        profile: "client",
        principalType: "client",
        principalId: clientId,
        personaId,
        actions: ["consultar", "primeiro_pedido_selecionados"],
        agentIds: [agentA],
      }),
    );
    expect(first.ok).toBe(true);
    if (!first.ok) {
      return;
    }
    await service.revoke({ grantId: first.value.grantId, actor: "human_session" });
    const second = await service.issue(
      issueInput({
        profile: "client",
        principalType: "client",
        principalId: clientId,
        personaId,
        actions: ["consultar"],
        agentIds: [agentA],
        bindingRevision: 3,
      }),
    );
    expect(second.ok).toBe(true);
    if (!second.ok) {
      return;
    }
    expect(second.value.grantId).not.toBe(first.value.grantId);
    const oldProof = await service.authorize(
      {
        proof: first.value.proof,
        origin: ORIGIN,
        authorityVersion: 1,
        credentialsUpdatedAt: now,
        personaId,
      },
      { action: "consultar", clientId, agentId: agentA },
    );
    expect(oldProof.ok).toBe(false);
    const newProofCannotSend = await service.authorize(
      {
        proof: second.value.proof,
        origin: ORIGIN,
        authorityVersion: 1,
        credentialsUpdatedAt: now,
        personaId,
      },
      {
        action: "primeiro_pedido_selecionados",
        clientId,
        agentId: agentA,
        agentIds: [agentA],
      },
    );
    expect(newProofCannotSend.ok).toBe(false);
  });

  it("V07: empty consent, JWT proof, child ceiling, rotation and owner without persona", async () => {
    const { service, principals } = setup();
    const clientId = randomUUID();
    const personaId = randomUUID();
    const ownerId = randomUUID();
    const agentA = randomUUID();
    principals.put(snapshot({ principalType: "client", principalId: clientId }));
    principals.put(snapshot({ principalType: "user", principalId: ownerId, role: "user" }));
    const parent = await service.issue(
      issueInput({
        profile: "client",
        principalType: "client",
        principalId: clientId,
        personaId,
        actions: ["consultar", "primeiro_pedido_selecionados", "reenviar"],
        agentIds: [agentA],
      }),
    );
    expect(parent.ok).toBe(true);
    if (!parent.ok) {
      return;
    }

    const emptyConsent = await service.authorize(
      {
        proof: parent.value.proof,
        origin: ORIGIN,
        authorityVersion: 1,
        credentialsUpdatedAt: now,
        personaId,
        selectedGrantIds: [],
      },
      { action: "consultar", clientId, agentId: agentA },
    );
    expect(emptyConsent.ok).toBe(false);

    const jwt = await service.authorize(
      {
        proof: "aaa.bbb.ccc",
        origin: ORIGIN,
        authorityVersion: 1,
        credentialsUpdatedAt: now,
        personaId,
      },
      { action: "consultar", clientId, agentId: agentA },
    );
    expect(jwt.ok).toBe(false);
    expect(isJwtLike("aaa.bbb.ccc")).toBe(true);

    const childDenied = await service.issue(
      issueInput({
        profile: "client",
        principalType: "client",
        principalId: clientId,
        personaId,
        actions: ["consultar", "primeiro_pedido_novo_id"],
        agentIds: [agentA],
        ceiling: {
          actions: parent.value.grant.actions,
          agentIds: parent.value.grant.agentIds,
        },
      }),
    );
    expect(childDenied.ok).toBe(false);

    const childOk = await service.issue(
      issueInput({
        profile: "client",
        principalType: "client",
        principalId: clientId,
        personaId,
        actions: ["consultar"],
        agentIds: [agentA],
        ceiling: {
          actions: parent.value.grant.actions,
          agentIds: parent.value.grant.agentIds,
        },
      }),
    );
    expect(childOk.ok).toBe(true);

    const owner = await service.issue(
      issueInput({
        profile: "owner",
        principalType: "user",
        principalId: ownerId,
        personaId: null,
        actions: ["consultar", "preparar_decisao"],
        agentIds: [agentA],
      }),
    );
    expect(owner.ok).toBe(true);
    if (!owner.ok) {
      return;
    }
    const ownerAuth = await service.authorize(
      {
        proof: owner.value.proof,
        origin: ORIGIN,
        authorityVersion: 1,
        credentialsUpdatedAt: now,
        personaId: null,
      },
      { action: "preparar_decisao", clientId: null, agentId: agentA },
    );
    expect(ownerAuth.ok).toBe(true);

    principals.put(
      snapshot({
        principalType: "client",
        principalId: clientId,
        credentialsUpdatedAt: new Date(now.getTime() + 1000),
      }),
    );
    const rotated = await service.authorize(
      {
        proof: parent.value.proof,
        origin: ORIGIN,
        authorityVersion: 1,
        credentialsUpdatedAt: now,
        personaId,
      },
      { action: "consultar", clientId, agentId: agentA },
    );
    expect(rotated.ok).toBe(false);
  });

  it("replays the same attempt across replicas without a new secret and conflicts on changed content", async () => {
    const { service, principals, grants } = setup();
    const clientId = randomUUID();
    const personaId = randomUUID();
    const agentA = randomUUID();
    const attemptId = randomUUID();
    principals.put(snapshot({ principalType: "client", principalId: clientId }));
    const input = issueInput({
      attemptId,
      profile: "client",
      principalType: "client",
      principalId: clientId,
      personaId,
      actions: ["consultar"],
      agentIds: [agentA],
    });
    const first = await service.issue(input);
    expect(first.ok).toBe(true);
    if (!first.ok) {
      return;
    }
    expect(first.value.proof.startsWith("mgv1_")).toBe(true);
    const listed = await service.listPublic("client", clientId);
    expect(JSON.stringify(listed)).not.toContain(first.value.proof);

    const restarted = new ManagementGrantService(grants, principals, new Set([ORIGIN]), () => now);
    const replay = await restarted.issue(input);
    expect((await restarted.readAttempt(attemptId))?.grantId).toBe(first.value.grantId);
    expect(replay.ok).toBe(true);
    if (!replay.ok) {
      return;
    }
    expect(replay.value.grantId).toBe(first.value.grantId);
    expect(replay.value.proof).toBe("");
    const lost = await service.readAttempt(attemptId);
    expect(lost?.grantId).toBe(first.value.grantId);
    expect(JSON.stringify(lost)).not.toContain(first.value.proof);

    const changed = await service.issue({
      ...input,
      actions: ["consultar", "reenviar"],
    });
    expect(changed.ok).toBe(false);
    if (!changed.ok) {
      expect(changed.error.code).toBe("GESTAO_VERSION_CONFLICT");
    }

    const extraAction = await service.authorize(
      {
        proof: first.value.proof,
        origin: ORIGIN,
        authorityVersion: 1,
        credentialsUpdatedAt: now,
        personaId,
      },
      { action: "reenviar", clientId, agentId: agentA, agentIds: [agentA] },
    );
    expect(extraAction.ok).toBe(false);
  });

  it("V22: a shared store shows revocation on the other replica before any TTL", async () => {
    const grants = new InMemoryManagementGrantRepository();
    const principals = new InMemoryManagementPrincipalRepository();
    const replicaA = new ManagementGrantService(grants, principals, new Set([ORIGIN]), () => now);
    const replicaB = new ManagementGrantService(grants, principals, new Set([ORIGIN]), () => now);
    const clientId = randomUUID();
    const personaId = randomUUID();
    const agentA = randomUUID();
    principals.put(snapshot({ principalType: "client", principalId: clientId }));
    const issued = await replicaA.issue(
      issueInput({
        profile: "client",
        principalType: "client",
        principalId: clientId,
        personaId,
        actions: ["consultar"],
        agentIds: [agentA],
      }),
    );
    expect(issued.ok).toBe(true);
    if (!issued.ok) {
      return;
    }
    await replicaA.revoke({ grantId: issued.value.grantId, actor: "human_session" });
    const blocked = await replicaB.authorize(
      {
        proof: issued.value.proof,
        origin: ORIGIN,
        authorityVersion: 1,
        credentialsUpdatedAt: now,
        personaId,
      },
      { action: "consultar", clientId, agentId: agentA },
    );
    expect(blocked.ok).toBe(false);

    principals.put(
      snapshot({
        principalType: "client",
        principalId: clientId,
        authorityVersion: 3,
        status: "active",
      }),
    );
    const afterUnblock = await replicaB.authorize(
      {
        proof: issued.value.proof,
        origin: ORIGIN,
        authorityVersion: 3,
        credentialsUpdatedAt: now,
        personaId,
      },
      { action: "consultar", clientId, agentId: agentA },
    );
    expect(afterUnblock.ok).toBe(false);
  });

  it("rejects unregistered origin and inactive principals", async () => {
    const { principals } = setup();
    const clientId = randomUUID();
    principals.put(snapshot({ principalType: "client", principalId: clientId, status: "blocked" }));
    const blockedService = new ManagementGrantService(
      new InMemoryManagementGrantRepository(),
      principals,
      new Set([ORIGIN]),
      () => now,
    );
    const blocked = await blockedService.issue(
      issueInput({
        profile: "client",
        principalType: "client",
        principalId: clientId,
        origin: ORIGIN,
      }),
    );
    expect(blocked.ok).toBe(false);

    principals.put(snapshot({ principalType: "client", principalId: clientId, status: "active" }));
    const badOrigin = await blockedService.issue(
      issueInput({
        profile: "client",
        principalType: "client",
        principalId: clientId,
        origin: "https://other.example",
      }),
    );
    expect(badOrigin.ok).toBe(false);
  });
});
