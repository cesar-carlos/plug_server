import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PwaPushService } from "../../../../src/application/services/pwa_push.service";
import { PwaOfflineAuthorizationService } from "../../../../src/application/services/pwa_offline_authorization.service";
import { MemoryPwaPushStore } from "../../../helpers/gestao-f05/memory_pwa_push_store";
import type { IClientAgentAccessRepository } from "../../../../src/domain/repositories/client_agent_access.repository.interface";
import type { IAgentRepository } from "../../../../src/domain/repositories/agent.repository.interface";

const vapidPublic = "public-only";

describe("F05 hub PWA invariants (H067–H070, simulated provider)", () => {
  it("H068 exposes only the public key and never private VAPID material", () => {
    const service = new PwaPushService(
      new MemoryPwaPushStore(),
      { send: async () => "sent" },
      {
        enabled: true,
        publicKey: vapidPublic,
      },
    );
    const published = service.publicKey();
    expect(published).toEqual({ enabled: true, publicKey: vapidPublic });
    expect(Object.keys(published).sort()).toEqual(["enabled", "publicKey"]);
    expect(JSON.stringify(published)).not.toMatch(/private/i);
  });

  it("H069/H070 isolate two installations and cancel only the chosen pending jobs", async () => {
    const store = new MemoryPwaPushStore();
    const service = new PwaPushService(
      store,
      { send: async () => "sent" },
      {
        enabled: true,
        publicKey: vapidPublic,
      },
    );
    const clientA = randomUUID();
    const clientB = randomUUID();
    const first = randomUUID();
    const second = randomUUID();
    await service.subscribe({
      clientId: clientA,
      installationId: first,
      endpoint: "https://fcm.googleapis.com/fcm/send/a1",
      p256dh: "p",
      auth: "a",
    });
    await service.subscribe({
      clientId: clientA,
      installationId: second,
      endpoint: "https://fcm.googleapis.com/fcm/send/a2",
      p256dh: "p",
      auth: "a",
    });
    await service.subscribe({
      clientId: clientB,
      installationId: randomUUID(),
      endpoint: "https://fcm.googleapis.com/fcm/send/b1",
      p256dh: "p",
      auth: "a",
    });
    await store.enqueue(clientA, { eventId: "evt-a", type: "access-approved" });
    await store.enqueue(clientB, { eventId: "evt-b", type: "access-revoked" });

    await service.unsubscribe(clientA, first);
    await service.unsubscribe(clientA, first);

    expect(store.subscriptions.has(`${clientA}:${first}`)).toBe(false);
    expect(store.subscriptions.has(`${clientA}:${second}`)).toBe(true);
    expect(
      store.deliveries.filter((row) => row.installationId === first).every((row) => row.done),
    ).toBe(true);
    expect(
      store.deliveries.some((row) => row.installationId === second && row.done === false),
    ).toBe(true);
    expect(store.deliveries.some((row) => row.clientId === clientB && row.done === false)).toBe(
      true,
    );
  });

  it("H067 issues exactly 24 hours and is not an API credential", async () => {
    const agentId = randomUUID();
    const access = {
      listAccessAgentIdsForClientIn: async () => [agentId],
    } as unknown as IClientAgentAccessRepository;
    const agents = {
      findByIds: async () => [{ agentId, status: "active" }],
    } as unknown as IAgentRepository;
    const service = new PwaOfflineAuthorizationService(
      access,
      agents,
      () => new Date("2026-12-22T12:00:00.000Z"),
    );
    const grant = await service.issue("client-a", [agentId]);
    expect(grant.version).toBe(1);
    expect(Date.parse(grant.expiresAt) - Date.parse(grant.issuedAt)).toBe(86_400_000);
    expect(grant).not.toHaveProperty("accessToken");
    expect(grant).not.toHaveProperty("refreshToken");
    expect(grant).not.toHaveProperty("token");
  });

  it.skip("Real Web Push provider delivery", () => {
    expect.fail("Simulação do provedor identificada; entrega real não é pass.");
  });
});
