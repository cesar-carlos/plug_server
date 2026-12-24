import { describe, expect, it } from "vitest";

import { spawnGestaoI02HubProcess } from "./helpers/gestao_i02_process";
import { GESTAO_I02_HUB_PORT } from "./helpers/gestao_i02_ports";

interface GestaoI02Fixture {
  readonly password: string;
  readonly agentOwner: { readonly email: string; readonly accessToken: string };
  readonly filialSul: {
    readonly clientId: string;
    readonly email: string;
    readonly accessToken: string;
  };
  readonly vendasOwnedId: string;
}

const readJson = async (response: Response): Promise<Record<string, unknown>> =>
  (await response.json()) as Record<string, unknown>;

describe(
  "I02 hub isolado (processo próprio, pin REST, sem /management)",
  { timeout: 45_000 },
  () => {
    it("sobe na 5388, sem /management, pede e decide no REST do pin; V05 permanece aberto", async () => {
      expect(GESTAO_I02_HUB_PORT).toBe(5388);
      expect(GESTAO_I02_HUB_PORT).not.toBe(5188);
      expect(GESTAO_I02_HUB_PORT).not.toBe(5288);
      const hub = await spawnGestaoI02HubProcess();
      try {
        expect(hub.port).toBe(5388);
        expect(hub.origin).toBe("http://127.0.0.1:5388");
        const health = await fetch(`${hub.origin}/__i02/health`);
        expect(health.status).toBe(200);
        const healthBody = await readJson(health);
        expect(healthBody).toMatchObject({
          isolated: true,
          productionCompose: false,
          managementRoutesMounted: false,
          persistence: "memory",
          prisma: false,
          port: 5388,
        });
        const management = await fetch(`${hub.origin}/api/v1/management/agents`);
        expect(management.status).toBe(404);
        const fixtureRes = await fetch(`${hub.origin}/__i02/fixture`);
        expect(fixtureRes.status).toBe(200);
        const fixture = (await fixtureRes.json()) as GestaoI02Fixture;
        const requested = await fetch(`${hub.origin}/api/v1/client/me/agents`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${fixture.filialSul.accessToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ agentIds: [fixture.vendasOwnedId] }),
        });
        expect(requested.status).toBe(200);
        const inbox = await fetch(`${hub.origin}/api/v1/me/client-access-requests?status=pending`, {
          headers: { authorization: `Bearer ${fixture.agentOwner.accessToken}` },
        });
        expect(inbox.status).toBe(200);
        const inboxBody = await readJson(inbox);
        const requests = Array.isArray(inboxBody.requests) ? inboxBody.requests : [];
        const pending = requests.find(
          (row) =>
            typeof row === "object" &&
            row !== null &&
            "agentId" in row &&
            row.agentId === fixture.vendasOwnedId,
        ) as { id?: string } | undefined;
        expect(typeof pending?.id).toBe("string");
        const attemptId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
        const approved = await fetch(
          `${hub.origin}/api/v1/me/client-access-requests/${pending?.id}/approve`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${fixture.agentOwner.accessToken}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ attemptId, expectedRevision: 1 }),
          },
        );
        expect(approved.status).toBe(200);
        const replay = await fetch(
          `${hub.origin}/api/v1/me/client-access-requests/${pending?.id}/approve`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${fixture.agentOwner.accessToken}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ attemptId, expectedRevision: 1 }),
          },
        );
        expect(replay.status).toBe(409);
        expect(replay.status).not.toBe(200);
      } finally {
        await hub.close();
      }
    });

    it("V05 refuses a stale approval and partial proof before accepting the current rejection", async () => {
      const hub = await spawnGestaoI02HubProcess();
      try {
        const fixture = (await (
          await fetch(`${hub.origin}/__i02/fixture`)
        ).json()) as GestaoI02Fixture;
        const base = `${hub.origin}/api/v1`;
        const ownerHeaders = {
          authorization: `Bearer ${fixture.agentOwner.accessToken}`,
          "content-type": "application/json",
        };
        const request = await fetch(`${base}/client/me/agents`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${fixture.filialSul.accessToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ agentIds: [fixture.vendasOwnedId] }),
        });
        expect(request.status).toBe(200);
        const inbox = await fetch(`${base}/me/client-access-requests?status=pending`, {
          headers: ownerHeaders,
        });
        const data = (await inbox.json()) as {
          requests: { id: string; agentId: string; revision: number; publicRef: string }[];
        };
        const row = data.requests.find((r) => r.agentId === fixture.vendasOwnedId);
        expect(row?.revision).toBe(1);
        expect(row?.publicRef).toEqual(expect.any(String));
        const decide = async (action: string, body: Record<string, unknown>): Promise<number> => {
          const res = await fetch(`${base}/me/client-access-requests/${row?.id}/${action}`, {
            method: "POST",
            headers: ownerHeaders,
            body: JSON.stringify(body),
          });
          await res.text();
          return res.status;
        };
        const attemptId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
        expect(await decide("approve", { attemptId })).toBe(400);
        expect(await decide("approve", { attemptId, expectedRevision: 999 })).toBe(409);
        expect(
          await decide("reject", {
            attemptId,
            expectedRevision: row?.revision,
            publicRef: row?.publicRef,
          }),
        ).toBe(200);
        expect(await decide("approve", { attemptId, expectedRevision: row?.revision })).toBe(409);
      } finally {
        await hub.close();
      }
    });

    it.skip("Prisma/$queryRaw neste isolado — persistência é memória; skip não é V05", () => {
      return;
    });
  },
);
