import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { env } from "../../../../src/shared/config/env";
import { getPrismaPool, prismaClient } from "../../../../src/infrastructure/database/prisma/client";
import { signAccessToken } from "../../../../src/shared/utils/jwt";
import { PrismaAgentRepository } from "../../../../src/infrastructure/repositories/prisma_agent.repository";
import { PrismaClientRepository } from "../../../../src/infrastructure/repositories/prisma_client.repository";
import { PrismaUserRepository } from "../../../../src/infrastructure/repositories/prisma_user.repository";
import { PrismaClientAgentAccessRepository } from "../../../../src/infrastructure/repositories/prisma_client_agent_access.repository";

describe.skipIf(env.persistenceMode !== "prisma")(
  "REST Prisma scopes and fresh projections",
  () => {
    const ownerId = randomUUID(),
      otherId = randomUUID(),
      clientId = randomUUID();
    const agentIds = [randomUUID(), randomUUID(), randomUUID()];
    const agents = new PrismaAgentRepository(),
      clients = new PrismaClientRepository();
    beforeAll(async () => {
      await prismaClient.$queryRaw`SELECT 1`;
      await prismaClient.user.createMany({
        data: [ownerId, otherId].map((id) => ({
          id,
          email: `rest-query-${id}@test.invalid`,
          passwordHash: "private-test-hash",
          status: "active" as const,
        })),
      });
      await prismaClient.agent.createMany({
        data: agentIds.map((agentId, i) => ({
          agentId,
          name: "Scope Search",
          status: i === 1 ? ("inactive" as const) : ("active" as const),
        })),
      });
      await prismaClient.agentIdentity.createMany({
        data: agentIds.map((agentId, i) => ({ agentId, userId: i === 2 ? otherId : ownerId })),
      });
      await prismaClient.client.create({
        data: {
          id: clientId,
          userId: ownerId,
          email: `rest-query-${clientId}@test.invalid`,
          passwordHash: "private-test-hash",
          name: "Projection",
          lastName: "Search",
          mobile: "123",
          status: "active",
        },
      });
    });
    afterAll(async () => {
      await prismaClient.user.deleteMany({ where: { id: { in: [ownerId, otherId] } } });
      await prismaClient.agent.deleteMany({ where: { agentId: { in: agentIds } } });
    });

    it("applies the same scope/filter to page and count without reading all linked IDs", async () => {
      const pg = createRequire(__filename)("pg") as {
        Client: { prototype: { query: (...args: unknown[]) => unknown } };
      };
      const original = pg.Client.prototype.query,
        queries: string[] = [];
      pg.Client.prototype.query = function (...args: unknown[]): unknown {
        const arg = args[0];
        if (typeof arg === "string") queries.push(arg);
        else if (
          arg !== null &&
          typeof arg === "object" &&
          "text" in arg &&
          typeof arg.text === "string"
        )
          queries.push(arg.text);
        return Reflect.apply(original, this, args);
      };
      try {
        const scope = { kind: "user" as const, userId: ownerId },
          filter = { search: "Scope Search", pageSize: 1 };
        const actual = await agents.findCatalogPage(scope, filter);
        expect(queries).toHaveLength(2);
        expect(queries.every((sql) => sql.includes("agent_identities"))).toBe(true);
        const legacy = await agents.findAll({ ...filter, agentIds: agentIds.slice(0, 2) });
        expect(actual).toEqual(legacy);
        expect((await agents.findCatalogPage(scope, { ...filter, status: "active" })).total).toBe(
          1,
        );
        expect((await agents.findCatalogPage(scope, { ...filter, page: 99 })).items).toEqual([]);
        expect((await agents.findCatalogPage({ kind: "user", userId: randomUUID() })).total).toBe(
          0,
        );
        expect(
          (await agents.findCatalogPage({ kind: "all" }, { search: "Scope Search" })).total,
        ).toBe(3);
        await prismaClient.agentIdentity.delete({ where: { agentId: agentIds[0]! } });
        expect((await agents.findCatalogPage(scope, filter)).total).toBe(1);
        await prismaClient.agentIdentity.create({
          data: { agentId: agentIds[0]!, userId: ownerId },
        });
        expect((await agents.findCatalogPage(scope, filter)).total).toBe(2);
        const plan =
          await prismaClient.$queryRaw`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT a.agent_id FROM agents a WHERE EXISTS (SELECT 1 FROM agent_identities i WHERE i.agent_id = a.agent_id AND i.user_id = ${ownerId}) ORDER BY a.name, a.agent_id LIMIT 20`;
        await mkdir("tmp", { recursive: true });
        await writeFile("tmp/rest-query-plans.json", JSON.stringify(plan, null, 2));
      } finally {
        pg.Client.prototype.query = original;
      }
    });

    it("reuses the SQL plan but rechecks authority before serving cached GET, HEAD or 304", async () => {
      const { createApp } = await import("../../../../src/app");
      const app = createApp();
      const id = randomUUID();
      const credentialsUpdatedAt = new Date("2026-01-01T03:14:15.321Z");
      await prismaClient.user.create({
        data: {
          id,
          email: `poll-${id}@test.invalid`,
          passwordHash: "unused",
          status: "active",
          role: "admin",
          credentialsUpdatedAt,
        },
      });
      const token = signAccessToken({
        sub: id,
        role: "admin",
        tokenType: "access",
        authority_version: 1,
        credentials_version: credentialsUpdatedAt.getTime(),
      });
      const poll = (path: string, method: "get" | "head" = "get"): request.Test =>
        request(app)[method](path).set("Authorization", `Bearer ${token}`);
      const catalog = "/api/v1/agents/catalog?scope=global";
      const registry = "/api/v1/agents?pageSize=20&scope=global";
      try {
        const first = await poll(catalog).expect(200);
        const etag = String(first.headers.etag);
        await poll(catalog).set("If-None-Match", etag).expect(304);
        await poll(registry).expect(200);
        const pool = await getPrismaPool();
        const plans = await pool.query<{ name: string }>(
          "SELECT name FROM pg_prepared_statements WHERE name = 'plug_server_user_authority_v1'",
        );
        expect(plans.rows).toHaveLength(1);
        const outage = vi.spyOn(pool, "query").mockImplementationOnce(() => {
          throw new Error("Simulated authority read failure");
        });
        try {
          await poll(catalog).set("If-None-Match", etag).expect(500);
        } finally {
          outage.mockRestore();
        }
        await poll(catalog).set("If-None-Match", etag).expect(304);
        await prismaClient.user.update({ where: { id }, data: { role: "user" } });
        await poll(catalog).set("If-None-Match", etag).expect(403);
        await poll(registry, "head").expect(403);
        await pool.query("DEALLOCATE plug_server_user_authority_v1");
        await prismaClient.user.update({
          where: { id },
          data: { role: "admin", status: "blocked", authorityVersion: 2 },
        });
        await poll(catalog, "head").set("If-None-Match", etag).expect(403);
        await prismaClient.user.update({
          where: { id },
          data: { status: "active", authorityVersion: 3 },
        });
        await poll(catalog).set("If-None-Match", etag).expect(401);
        await poll(registry).expect(401);
        const current = signAccessToken({
          sub: id,
          role: "admin",
          tokenType: "access",
          authority_version: 3,
          credentials_version: credentialsUpdatedAt.getTime(),
        });
        const conditional = (): request.Test =>
          request(app)
            .get(catalog)
            .set("Authorization", `Bearer ${current}`)
            .set("If-None-Match", etag);
        await conditional().expect(304);
        await prismaClient.user.update({
          where: { id },
          data: { credentialsUpdatedAt: new Date(credentialsUpdatedAt.getTime() + 1) },
        });
        await conditional().expect(401);
      } finally {
        await prismaClient.user.delete({ where: { id } });
      }
    });

    it("reads fresh authority without the per-request ORM lookup, including after reconnect", async () => {
      const users = new PrismaUserRepository();
      const credentialsUpdatedAt = new Date("2026-01-01T03:14:15.321Z");
      const id = randomUUID();
      await prismaClient.user.create({
        data: {
          id,
          email: `authority-${id}@test.invalid`,
          passwordHash: "unused",
          credentialsUpdatedAt,
          status: "active",
        },
      });
      const lookup = vi.spyOn(prismaClient.user, "findUnique");
      try {
        expect(await users.findActiveSnapshotById(id)).toEqual({
          id,
          status: "active",
          role: "user",
          authorityVersion: 1,
          credentialsUpdatedAt,
        });
        expect(lookup).not.toHaveBeenCalled();
        const updated = await prismaClient.user.update({
          where: { id },
          data: { status: "blocked", role: "admin", authorityVersion: { increment: 1 } },
        });
        expect(await users.findActiveSnapshotById(id)).toEqual({
          id,
          status: "blocked",
          role: "admin",
          authorityVersion: updated.authorityVersion,
          credentialsUpdatedAt,
        });
        expect(await users.findActiveSnapshotById("' OR 1=1 --")).toBeNull();
        await prismaClient.$disconnect();
        expect(await users.findActiveSnapshotById(id)).toMatchObject({ status: "blocked" });
      } finally {
        lookup.mockRestore();
        await prismaClient.user.delete({ where: { id } });
      }
    });

    it("projects token presence with null, empty, nonempty and missing access semantics", async () => {
      const repository = new PrismaClientAgentAccessRepository();
      const tokens = [null, "", " "];
      await prismaClient.clientAgentAccess.createMany({
        data: agentIds.map((agentId, index) => ({
          clientId,
          agentId,
          clientToken: tokens[index] ?? null,
        })),
      });
      try {
        const missing = randomUUID();
        expect(
          await repository.listClientTokenPresenceForClientIn(clientId, [
            ...agentIds,
            agentIds[0]!,
            missing,
          ]),
        ).toEqual(
          new Map([
            [agentIds[0], false],
            [agentIds[1], false],
            [agentIds[2], true],
          ]),
        );
        expect(await repository.listClientTokenPresenceForClientIn(randomUUID(), agentIds)).toEqual(
          new Map(),
        );
        expect(await repository.listClientTokenPresenceForClientIn(clientId, [])).toEqual(
          new Map(),
        );
        expect(
          await repository.listClientTokenPresenceForClientIn("' OR 1=1 --", agentIds),
        ).toEqual(new Map());
        await prismaClient.clientAgentAccess.update({
          where: { clientId_agentId: { clientId, agentId: agentIds[2]! } },
          data: { clientToken: null },
        });
        expect(
          (await repository.listClientTokenPresenceForClientIn(clientId, agentIds)).get(
            agentIds[2]!,
          ),
        ).toBe(false);
      } finally {
        await prismaClient.clientAgentAccess.deleteMany({ where: { clientId } });
      }
    });

    it("reads client authority directly on every check without loading a client entity", async () => {
      const current = await prismaClient.client.findUniqueOrThrow({ where: { id: clientId } });
      const lookup = vi.spyOn(prismaClient.client, "findUnique");
      try {
        const first = await clients.findActiveSnapshotById(clientId);
        expect(first).toEqual({
          id: clientId,
          status: current.status,
          credentialsUpdatedAt: current.credentialsUpdatedAt,
          authorityVersion: current.authorityVersion,
        });
        expect(lookup).not.toHaveBeenCalled();
        const changed = await prismaClient.client.update({
          where: { id: clientId },
          data: {
            authorityVersion: { increment: 1 },
            credentialsUpdatedAt: new Date("2026-01-01T01:02:03.456Z"),
          },
        });
        expect(await clients.findActiveSnapshotById(clientId)).toMatchObject({
          authorityVersion: changed.authorityVersion,
          credentialsUpdatedAt: changed.credentialsUpdatedAt,
        });
        expect(await clients.findActiveSnapshotById("' OR 1=1 --")).toBeNull();
      } finally {
        lookup.mockRestore();
      }
    });

    it("returns only managed response fields while preserving optional columns and fresh status", async () => {
      const snapshot = await clients.findManagedClient(clientId);
      expect(snapshot).toMatchObject({ id: clientId, mobile: "123", status: "active" });
      expect(snapshot).not.toHaveProperty("passwordHash");
      expect(snapshot).not.toHaveProperty("credentialsUpdatedAt");
      expect(snapshot).not.toHaveProperty("thumbnailUrl");
      const page = await clients.listManagedClients(ownerId, { search: " Search ", pageSize: 1 });
      expect(page.items).toEqual([snapshot]);
      expect(page.total).toBe(1);
      await prismaClient.client.update({ where: { id: clientId }, data: { status: "blocked" } });
      expect((await clients.findActiveSnapshotById(clientId))?.status).toBe("blocked");
      expect((await clients.listManagedClients(ownerId, { status: "active" })).total).toBe(0);
      expect((await clients.findById(clientId))?.passwordHash).toBe("private-test-hash");
    });
  },
);
