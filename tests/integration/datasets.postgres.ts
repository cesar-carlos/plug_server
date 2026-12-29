import { randomUUID, randomBytes } from "node:crypto";

import { io } from "socket.io-client";
import { it, expect } from "vitest";
import request from "supertest";
import { prismaClient as db } from "../../src/infrastructure/database/prisma/client";
import { env } from "../../src/shared/config/env";
import { signAccessToken } from "../../src/shared/utils/jwt";
import { encodePayloadFrame, decodePayloadFrame } from "../../src/shared/utils/payload_frame";
import { parseDatasetTokens } from "../../src/shared/config/dataset_tokens";
import { overrideEnv } from "../helpers/override_env";
import { createTestServer } from "../helpers/test_server";
import { agentRegistry } from "../../src/presentation/socket/hub/registries/agent_registry";
import {
  acquireRestAgentDispatchSlot,
  getRestAgentDispatchQueueDepth,
} from "../../src/presentation/socket/hub/relay/rest_agent_dispatch_queue";
import { bridgeSingleCommandSchema } from "../../src/shared/validators/agent_command";
import { PrismaDatasetRepository } from "../../src/infrastructure/repositories/prisma_dataset.repository";
import { keyHash } from "../../src/application/datasets/dataset_admin";
import { addDatasetGrants } from "../helpers/dataset_grants";

const target = new URL(env.databaseUrl);
if (
  env.nodeEnv !== "test" ||
  env.persistenceMode !== "prisma" ||
  target.hostname !== "127.0.0.1" ||
  target.pathname !== "/datasets_test" ||
  env.emailSenderMode !== "noop"
)
  throw new Error("Use disposable loopback datasets_test");
const agentId = randomUUID();
const identityHash = "a".repeat(64);
const parameters = { CodEmpresa: 1, DataInicial: "2026-12-01", DataFinal: "2027-01-01" };
const pagination = { pageSize: 1000 };
const stockPageSize = 2;
const query = { agentId, parameters, pagination };
const credentials = "/api/v1/admin/datasets/credentials";
const datasets = "/api/v1/datasets";
const url = datasets + "/vendas/execute";
const fresh = (): string => randomUUID() + "@example.test";

it("authorizes explicit publications independently and reconciles Vendas over the live socket", async () => {
  const server = await createTestServer();
  const base = server.getUrl();
  const user = await db.user.create({
    data: { role: "admin", email: fresh(), status: "active", passwordHash: "fixture" },
  });
  const owner = await db.user.create({
    data: { role: "user", email: fresh(), status: "active", passwordHash: "fixture" },
  });
  const client = await db.client.create({
    data: {
      email: fresh(),
      status: "active",
      name: "First",
      lastName: "Test",
      passwordHash: "fixture",
      userId: owner.id,
    },
  });
  const clientId = client.id;
  const readToken = randomBytes(24).toString("hex");
  const previous = env.datasetTokens;
  const second = "b".repeat(64);
  overrideEnv(
    "datasetTokens",
    parseDatasetTokens(
      JSON.stringify(
        [identityHash, second].map((hash, i) => ({
          agentId,
          clientId,
          identityHash: hash,
          ownerId: owner.id,
          token: i === 0 ? readToken : randomUUID(),
        })),
      ),
    ),
  );
  const auth = (account: typeof user, agent = false): string =>
    signAccessToken({
      sub: account.id,
      principal_type: "user",
      role: agent ? "agent" : account.role,
      credentials_version: account.credentialsUpdatedAt.getTime(),
      authority_version: account.authorityVersion,
      tokenType: "access",
      ...(agent ? { agent_id: agentId, installation_version: 0 } : {}),
    });
  const admin = "Bearer " + auth(user);
  const socket = io(base + "/agents", {
    auth: { token: auth(owner, true) },
    transports: ["websocket"],
    autoConnect: false,
    reconnection: false,
  });
  const wait = (name: string): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      socket.once(name, () => resolve());
      socket.once("connect_error", reject);
    });
  let sent = 0;
  let limit = 2501;
  let failure = false;
  let throttled = false;
  const sizes: number[] = [];
  const markers = new Map<string, number>();
  const source = Array.from({ length: 2501 }, (_, i) => ({
    id: i + 1,
    empresa: 1,
    filial: 3,
    data_venda: "2026-12-01T00:00:00.000",
    valor_total: "10.00",
  }));
  const stockSource = [1, 2, 3].map((id) => ({
    id,
    empresa: 1,
    filial: 3,
    data_movimento: "2026-12-02",
    quantidade: 9,
  }));
  const post = (path: string, key: string, body: object): request.Test =>
    request(base).post(path).set("Authorization", key).send(body);
  const get = (path: string, key: string): request.Test =>
    request(base).get(path).query({ agentId }).set("Authorization", key);
  const issue = async (channel: string): Promise<{ key: string; credentialId: string }> => {
    const response = await post(credentials, admin, { kind: "issue", clientId, channel }).expect(
      200,
    );
    const { credential, credentialId } = response.body.data as {
      credential: string;
      credentialId: string;
    };
    return { key: "Dataset " + credential, credentialId };
  };
  const revisions = new Map<string, number>();
  const change = async (
    body: object,
    id = "vendas",
  ): Promise<{ enabled: boolean; integrations: string[] }> => {
    const response = await post("/api/v1/admin/datasets/" + id, admin, {
      ...body,
      agentId,
      revision: revisions.get(id) ?? 0,
    }).expect(200);
    revisions.set(id, response.body.data.revision as number);
    return response.body.data as { enabled: boolean; integrations: string[] };
  };
  const register = {
    kind: "register",
    template: "vendas-v1",
    database: "fixture",
    dialect: "sybase",
    identityHash,
  };
  const grant = (credentialId: string): object => ({
    kind: "grant",
    credentialId,
    company: 1,
    branch: 3,
  });
  const publish = (channel: string, enabled = true): object => ({
    kind: "publish",
    channel,
    enabled,
  });
  try {
    await db.agent.create({
      data: {
        agentId,
        name: "Synthetic",
        agentIdentities: { create: { userId: owner.id } },
        clientAccesses: { create: { clientId } },
      },
    });
    const ready = wait("connection:ready");
    socket.connect();
    await ready;
    socket.on("rpc:request", (raw: unknown) => {
      const frame = decodePayloadFrame(raw);
      if (!frame.ok) throw new Error("invalid frame");
      const command = bridgeSingleCommandSchema.parse(frame.value.data);
      if (command.method !== "sql.execute") {
        socket.emit(
          "rpc:response",
          encodePayloadFrame({ jsonrpc: "2.0", id: command.id, result: {} }),
        );
        return;
      }
      sent++;
      const { sql, params, client_token, expectedSource, options } = command.params;
      expect(command.id).toBeTruthy();
      if (!options?.read_only) throw new Error("Missing protected read");
      const stock = sql.includes("bi.estoque");
      expect(expectedSource?.identityHash).toBe(stock ? second : identityHash);
      expect(params).toEqual({
        empresa: 1,
        filial: 3,
        inicio: parameters.DataInicial,
        fim: parameters.DataFinal,
      });
      if (!stock) expect(client_token).toBe(readToken);
      expect(sql).toMatch(/ORDER BY id$/);
      const pageSize = stock ? stockPageSize : pagination.pageSize;
      // A guarded read must not inherit the negotiated 50,000-row materialization budget.
      if (failure || throttled || options.max_rows !== pageSize) {
        socket.emit(
          "rpc:response",
          encodePayloadFrame({
            jsonrpc: "2.0",
            id: command.id,
            error: throttled
              ? {
                  code: -32013,
                  message: readToken,
                  data: { retry_after_ms: 1501, private: readToken },
                }
              : { code: -32000, message: readToken },
          }),
        );
        return;
      }
      const page = options.cursor ? markers.get(options.cursor)! : 1;
      expect(
        options.cursor
          ? options.page === undefined && options.page_size === undefined
          : options.page === 1 && options.page_size === pageSize,
      ).toBe(true);
      const end = stock ? stockSource.length : limit;
      const rows = (stock ? stockSource : source).slice(
        (page - 1) * pageSize,
        Math.min(page * pageSize, end),
      );
      sizes.push(rows.length);
      const more = page * pageSize < end;
      const cursor = randomUUID();
      if (more) markers.set(cursor, page + 1);
      socket.emit(
        "rpc:response",
        encodePayloadFrame({
          jsonrpc: "2.0",
          id: command.id,
          result: {
            rows,
            row_count: rows.length,
            truncated: false,
            pagination: {
              page,
              page_size: pageSize,
              returned_rows: rows.length,
              has_next_page: more,
              has_previous_page: page > 1,
              ...(more ? { next_cursor: cursor } : {}),
            },
          },
        }),
      );
    });
    const ack = wait("agent:capabilities");
    socket.emit(
      "agent:register",
      encodePayloadFrame({
        agentId,
        timestamp: new Date().toISOString(),
        capabilities: {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
          extensions: {
            sqlReadOnly: 1,
            sqlGuardedPagination: 1,
            sourceIdentity: 1,
            streamingResults: true,
          },
        },
      }),
    );
    await ack;
    await expect.poll(() => agentRegistry.getProtocolReadiness(agentId).ready).toBe(true);
    const bi = await issue("powerbi"),
      excel = await issue("excel"),
      mcp = await issue("mcp"),
      api = await issue("external_api"),
      other = await issue("mcp");
    await post(credentials, admin, { kind: "issue", clientId, channel: "unknown" }).expect(400);
    await post(credentials, "Bearer " + auth(owner), {
      kind: "issue",
      clientId,
      channel: "mcp",
    }).expect(403);
    await post(url, bi.key, query).expect(403);
    expect(await change(register)).toMatchObject({ enabled: false, integrations: [] });
    await post("/api/v1/admin/datasets/vendas", admin, {
      ...register,
      agentId,
      revision: 0,
    }).expect(409);
    await change({ kind: "enable", enabled: true });
    const unrelated = await db.client.create({
      data: {
        email: fresh(),
        status: "active",
        name: "Second",
        lastName: "Test",
        passwordHash: "fixture",
        userId: owner.id,
      },
    });
    const foreign = await post(credentials, admin, {
      kind: "issue",
      clientId: unrelated.id,
      channel: "mcp",
    }).expect(200);
    await post("/api/v1/admin/datasets/vendas", admin, {
      ...grant(foreign.body.data.credentialId as string),
      agentId,
      revision: revisions.get("vendas"),
    }).expect(403);
    await post(url, "Dataset " + String(foreign.body.data.credential), query).expect(403);
    for (const credential of [bi, excel, mcp, api]) await change(grant(credential.credentialId));
    await change(publish("excel"));
    expect((await get(datasets, bi.key).expect(200)).body.data.total).toBe(0);
    await get(datasets + "/vendas", bi.key).expect(403);
    await get(datasets + "/vendas/schema", excel.key).expect(200);
    await change(publish("powerbi"));
    await change(publish("mcp"));
    await get(datasets + "/vendas", mcp.key).expect(200);
    await get(datasets + "/vendas", other.key).expect(403);
    await get(datasets + "/vendas", api.key).expect(403);
    await change(publish("external_api"));
    await get(datasets + "/vendas", api.key).expect(200);
    await post(url, bi.key, query).set("X-Integration", "mcp").expect(400);
    await post(url, bi.key, { ...query, sql: "DELETE FROM test" }).expect(400);
    await post(url, bi.key, { ...query, pagination: { pageSize: 1001 } }).expect(400);
    await post(url, bi.key, { ...query, pagination: { ...pagination, max_rows: 50000 } }).expect(
      400,
    );
    await post(url, bi.key, { ...query, parameters: { ...parameters, CodFilial: 4 } }).expect(403);
    await post(url, bi.key, { ...query, agentId: randomUUID() }).expect(403);
    await post("/api/v1/agents/commands", bi.key, {}).expect(401);
    await post(credentials, bi.key, {}).expect(401);
    expect(sent).toBe(0);
    const next = (cursor: string): object => ({ ...query, pagination: { ...pagination, cursor } });
    const read = async (
      key: string,
      body: object,
    ): Promise<{
      columns: unknown[];
      rows: { id: number; valor_total: string }[];
      pagination: { nextCursor: string; hasMore: boolean };
    }> => {
      const result = await post(url, key, body).expect(200);
      expect(result.body.requestId).toBeTruthy();
      expect(result.text).not.toContain(readToken);
      return result.body.data as {
        columns: unknown[];
        rows: { id: number; valor_total: string }[];
        pagination: { nextCursor: string; hasMore: boolean };
      };
    };
    const first = await read(bi.key, query);
    const cursor = first.pagination.nextCursor;
    expect(markers.has(cursor)).toBe(false);
    await post(url, excel.key, next(cursor)).expect(410);
    await post(url, bi.key, {
      ...next(cursor),
      parameters: { ...parameters, DataFinal: "2027-01-02" },
    }).expect(410);
    expect(sent).toBe(1);
    const secondPage = await read(bi.key, next(cursor));
    await post(url, bi.key, next(cursor)).expect(410);
    const third = await read(bi.key, next(secondPage.pagination.nextCursor));
    expect(third.pagination).toEqual({ nextCursor: null, hasMore: false });
    const all = [...first.rows, ...secondPage.rows, ...third.rows];
    expect(sizes).toEqual([1000, 1000, 501]);
    expect(all.map((r) => r.id)).toEqual(source.map((r) => r.id));
    expect(all.reduce((sum, r) => sum + Number(r.valor_total.replace(".", "")), 0)).toBe(2501000);
    const pending = await read(bi.key, query);
    await change(publish("powerbi", false));
    await post(url, bi.key, next(pending.pagination.nextCursor)).expect(403);
    expect(sent).toBe(4);
    await change(publish("powerbi"));
    await post(url, bi.key, next(pending.pagination.nextCursor)).expect(410);
    limit = 0;
    const empty = await read(excel.key, query);
    expect(empty.rows).toEqual([]);
    expect(empty.columns).toHaveLength(5);
    limit = 2000;
    const exact = await read(api.key, query);
    expect((await read(api.key, next(exact.pagination.nextCursor))).pagination.hasMore).toBe(false);
    await change(
      { ...register, identityHash: second, template: "estoque-v1", database: "warehouse" },
      "estoque",
    );
    await change({ kind: "enable", enabled: true }, "estoque");
    await change(grant(mcp.credentialId), "estoque");
    await change(publish("mcp"), "estoque");
    expect((await get(datasets, mcp.key)).body.data.total).toBe(2);
    expect((await get(datasets, api.key)).body.data.total).toBe(1);
    const stockUrl = datasets + "/estoque/execute";
    const stockQuery = { ...query, pagination: { pageSize: stockPageSize } };
    const stockFirst = await post(stockUrl, mcp.key, stockQuery).expect(200);
    expect(stockFirst.body.data.rows).toEqual(stockSource.slice(0, stockPageSize));
    const stockCursor = stockFirst.body.data.pagination.nextCursor as string;
    const sentBeforeResize = sent;
    await post(stockUrl, mcp.key, next(stockCursor)).expect(410);
    expect(sent).toBe(sentBeforeResize);
    const stockLast = await post(stockUrl, mcp.key, {
      ...stockQuery,
      pagination: { pageSize: stockPageSize, cursor: stockCursor },
    }).expect(200);
    expect(stockLast.body.data.rows).toEqual(stockSource.slice(stockPageSize));
    expect(stockLast.body.data.pagination).toEqual({ hasMore: false, nextCursor: null });
    const repo = new PrismaDatasetRepository();
    const hash = keyHash(mcp.key.slice("Dataset ".length));
    const target = { agentId, datasetId: "estoque" };
    const liveGrants = await repo.resolve(hash);
    expect(liveGrants).toHaveLength(2);
    const scoped = liveGrants.filter((g) => g.datasetId === "estoque");
    expect(await repo.resolve(hash, target)).toEqual(scoped);
    expect(await repo.resolve(hash, { ...target, agentId: randomUUID() })).toEqual([]);
    expect(await repo.resolve(hash, { ...target, datasetId: "other" })).toEqual([]);
    await expect(repo.resolve(keyHash(randomUUID()), target)).rejects.toMatchObject({
      statusCode: 401,
    });
    await addDatasetGrants(
      { agentId, ownerId: owner.id, clientId, credentialId: mcp.credentialId },
      999,
    );
    await expect(repo.resolve(hash, target)).rejects.toMatchObject({ statusCode: 403 });
    await expect(repo.resolve(hash)).rejects.toMatchObject({ statusCode: 403 });
    await post(stockUrl, mcp.key, stockQuery).expect(403);
    await db.dataset.update({
      where: { agentId_id: { agentId, id: "extra_0" } },
      data: { enabled: false },
    });
    expect(await repo.resolve(hash)).toHaveLength(1000);
    expect(await repo.resolve(hash, target)).toEqual(scoped);
    await db.dataset.deleteMany({ where: { agentId, id: { startsWith: "extra_" } } });
    const oldMax = env.socketRestAgentMaxInflight;
    overrideEnv("socketRestAgentMaxInflight", 1);
    const release = await acquireRestAgentDispatchSlot(agentId);
    const beforeQueue = sent;
    try {
      const queued = post(url, api.key, query).then((r) => r.status);
      await expect.poll(() => getRestAgentDispatchQueueDepth(agentId)).toBe(1);
      await change(publish("external_api", false));
      release();
      expect(await queued).toBe(403);
      expect(sent).toBe(beforeQueue);
    } finally {
      release();
      overrideEnv("socketRestAgentMaxInflight", oldMax);
    }
    failure = true;
    const denied = await post(url, mcp.key, query).expect(422);
    expect(denied.text).not.toContain(readToken);
    failure = false;
    const waiting = (await read(excel.key, query)).pagination.nextCursor;
    const beforeThrottle = sent;
    throttled = true;
    const limited = await post(stockUrl, mcp.key, stockQuery).expect(429);
    expect(limited.headers["retry-after"]).toBe("2");
    expect(limited.body.code).toBe("TOO_MANY_REQUESTS");
    expect(limited.text).not.toContain(readToken);
    throttled = false;
    const paused = await post(url, excel.key, next(waiting)).expect(429);
    expect(Number(paused.headers["retry-after"])).toBeGreaterThan(0);
    expect(sent).toBe(beforeThrottle + 1);
    await change({ kind: "revoke", credentialId: mcp.credentialId });
    await post(url, mcp.key, query).expect(403);
    await new Promise((resolve) => setTimeout(resolve, 1550));
    await post(url, excel.key, next(waiting)).expect(200);
    await post(url, excel.key, next(waiting)).expect(410);
    expect(sent).toBe(beforeThrottle + 2);
    await change({ kind: "enable", enabled: false });
    await post(url, excel.key, query).expect(403);
    await post(credentials, admin, { kind: "withdraw", credentialId: bi.credentialId }).expect(200);
    await get(datasets, bi.key).expect(401);
    const audit = await db.auditEvent.findMany({
      where: { actorUserId: user.id, eventType: { startsWith: "datasets." } },
    });
    expect(audit.some((a) => a.eventType === "datasets.revoke")).toBe(true);
    expect(JSON.stringify(audit)).not.toContain(readToken);
    socket.disconnect();
    await expect.poll(() => agentRegistry.isRegistered(agentId)).toBe(false);
    await post(datasets + "/estoque/execute", mcp.key, query).expect(503);
    await db.client.update({
      where: { id: clientId },
      data: { authorityVersion: { increment: 1 } },
    });
    await get(datasets, mcp.key).expect(401);
    await db.clientAgentAccess.delete({ where: { clientId_agentId: { agentId, clientId } } });
    expect(await db.datasetGrant.count({ where: { agentId } })).toBe(0);
  } finally {
    socket.disconnect();
    await server.close();
    overrideEnv("datasetTokens", previous);
  }
});
