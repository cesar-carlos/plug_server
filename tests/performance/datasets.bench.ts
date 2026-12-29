import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { io } from "socket.io-client";
import request from "supertest";
import { expect, it } from "vitest";
import { keyHash } from "../../src/application/datasets/dataset_admin";
import { prismaClient as db } from "../../src/infrastructure/database/prisma/client";
import { agentRegistry } from "../../src/presentation/socket/hub/registries/agent_registry";
import { parseDatasetTokens } from "../../src/shared/config/dataset_tokens";
import { env } from "../../src/shared/config/env";
import { signAccessToken } from "../../src/shared/utils/jwt";
import { decodePayloadFrame, encodePayloadFrame } from "../../src/shared/utils/payload_frame";
import { bridgeSingleCommandSchema } from "../../src/shared/validators/agent_command";
import { addDatasetGrants } from "../helpers/dataset_grants";
import { overrideEnv } from "../helpers/override_env";
import { createTestServer } from "../helpers/test_server";
import {
  datasetProfiles,
  datasetRegressions,
  samples,
  summarizeDatasetBench,
  warmups,
  type DatasetBenchReport,
  type DatasetProfile,
} from "./dataset_bench_report";

const target = new URL(env.databaseUrl);
if (
  env.nodeEnv !== "test" ||
  env.persistenceMode !== "prisma" ||
  env.emailSenderMode !== "noop" ||
  target.hostname !== "127.0.0.1" ||
  target.pathname !== "/datasets_test" ||
  target.search
)
  throw new Error("Use a disposable loopback datasets_test database");

const parameters = { CodEmpresa: 1, DataInicial: "2026-12-01", DataFinal: "2027-01-01" };
const identityHash = "a".repeat(64);
const email = (): string => randomUUID() + "@example.test";

async function seed({ dataset, grants }: DatasetProfile): Promise<{
  agentId: string;
  token: string;
  jwt: string;
  credential: string;
}> {
  const agentId = randomUUID();
  const owner = await db.user.create({
    data: { email: email(), role: "user", status: "active", passwordHash: "fixture" },
  });
  const client = await db.client.create({
    data: {
      email: email(),
      name: "Load",
      lastName: "Test",
      userId: owner.id,
      status: "active",
      passwordHash: "fixture",
    },
  });
  const clientId = client.id;
  await db.agent.create({
    data: {
      agentId,
      name: "Fixture",
      agentIdentities: { create: { userId: owner.id } },
      clientAccesses: { create: { clientId } },
    },
  });
  const credential = "bi_" + randomBytes(32).toString("base64url");
  const key = await db.datasetCredential.create({
    data: {
      keyHash: keyHash(credential),
      clientId,
      channel: "mcp",
      authorityVersion: client.authorityVersion,
      credentialsUpdatedAt: client.credentialsUpdatedAt,
      expiresAt: new Date(Date.now() + 3600000),
    },
  });
  await db.dataset.create({
    data: {
      agentId,
      id: dataset,
      template: dataset + "-v1",
      ownerId: owner.id,
      database: "fixture",
      dialect: "sybase",
      identityHash,
      enabled: true,
      publications: { create: { channel: "mcp" } },
    },
  });
  await db.datasetGrant.create({
    data: {
      clientId,
      agentId,
      datasetId: dataset,
      credentialId: key.id,
      company: 1,
      branch: 3,
    },
  });
  if (grants > 1)
    await addDatasetGrants(
      { clientId, agentId, ownerId: owner.id, credentialId: key.id },
      grants - 1,
    );
  const token = randomUUID();
  overrideEnv(
    "datasetTokens",
    parseDatasetTokens(
      JSON.stringify([{ agentId, ownerId: owner.id, clientId, identityHash, token }]),
    ),
  );
  const jwt = signAccessToken({
    sub: owner.id,
    principal_type: "user",
    role: "agent",
    credentials_version: owner.credentialsUpdatedAt.getTime(),
    authority_version: owner.authorityVersion,
    tokenType: "access",
    agent_id: agentId,
    installation_version: 0,
  });
  return { agentId, token, jwt, credential };
}

async function measure(
  base: string,
  profile: DatasetProfile,
): Promise<DatasetBenchReport["profiles"][number]> {
  const { dataset, pageSize } = profile;
  const { agentId, token, jwt, credential } = await seed(profile);
  const pages = [0, 1].map((index) =>
    Array.from({ length: pageSize }, (_, offset) => ({
      id: index * pageSize + offset + 1,
      empresa: 1,
      filial: 3,
      ...(dataset === "estoque"
        ? { data_movimento: "2026-12-01", quantidade: 9 }
        : { data_venda: "2026-12-01", valor_total: "10.00" }),
    })),
  );
  const expected = pages.map((rows) => JSON.stringify(rows));
  const socket = io(base + "/agents", {
    auth: { token: jwt },
    transports: ["websocket"],
    autoConnect: false,
    reconnection: false,
  });
  const wait = (event: string): Promise<void> =>
    new Promise((resolve, reject) => {
      socket.once(event, () => resolve());
      socket.once("connect_error", reject);
    });
  const ids = new Set<string>();
  let native: string | undefined;
  socket.on("rpc:request", (raw: unknown) => {
    const frame = decodePayloadFrame(raw);
    assert.ok(frame.ok);
    const command = bridgeSingleCommandSchema.parse(frame.value.data);
    const respond = (result: object): void => {
      socket.emit("rpc:response", encodePayloadFrame({ jsonrpc: "2.0", id: command.id, result }));
    };
    if (command.method === "agent.getProfile") return respond({});
    assert.ok(
      command.method === "sql.execute" && typeof command.id === "string" && !ids.has(command.id),
    );
    ids.add(command.id);
    const { options, client_token, expectedSource, sql } = command.params;
    assert.ok(
      client_token === token && options?.read_only && expectedSource?.identityHash === identityHash,
    );
    assert.ok(sql.includes("bi." + dataset) && options.max_rows === pageSize);
    const first = ids.size % 2 === 1;
    assert.ok(
      first
        ? options.page === 1 && options.page_size === pageSize && !options.cursor
        : native &&
            options.cursor === native &&
            options.page === undefined &&
            options.page_size === undefined,
    );
    native = first ? randomUUID() : undefined;
    respond({
      rows: pages[first ? 0 : 1],
      row_count: pageSize,
      truncated: false,
      pagination: {
        page: first ? 1 : 2,
        page_size: pageSize,
        returned_rows: pageSize,
        has_next_page: first,
        has_previous_page: !first,
        next_cursor: native,
      },
    });
  });
  try {
    const ready = wait("connection:ready");
    socket.connect();
    await ready;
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
    const read = (cursor?: string): request.Test =>
      request(base)
        .post("/api/v1/datasets/" + dataset + "/execute")
        .set("Authorization", "Dataset " + credential)
        .send({ agentId, parameters, pagination: { pageSize, cursor } })
        .expect(200);
    const extractionMs: number[] = [];
    let rows = 0;
    for (let index = 0; index < warmups + samples; index++) {
      const start = performance.now();
      const first = await read();
      const cursor: unknown = first.body.data.pagination.nextCursor;
      assert.ok(typeof cursor === "string" && cursor.length === 43 && cursor !== native);
      const last = await read(cursor);
      const elapsed = performance.now() - start;
      for (const [part, response] of [first, last].entries()) {
        assert.ok(response.body.success && response.body.requestId);
        assert.ok(response.body.data.pagination.hasMore === (part === 0));
        assert.ok(JSON.stringify(response.body.data.rows) === expected[part]);
        if (index >= warmups) rows += response.body.data.rows.length;
      }
      assert.equal(last.body.data.pagination.nextCursor, null);
      assert.equal(ids.size, (index + 1) * 2);
      if (index >= warmups) extractionMs.push(elapsed);
    }
    return { ...profile, extractionMs, rows, dispatches: ids.size - warmups * 2 };
  } finally {
    socket.disconnect();
  }
}

it("measures complete verified two-page extractions through PostgreSQL, HTTP and Socket.IO", async () => {
  const previous = env.datasetTokens;
  const server = await createTestServer();
  const report: DatasetBenchReport = {
    version: 1,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    warmups,
    profiles: [],
  };
  try {
    for (const profile of datasetProfiles)
      report.profiles.push(await measure(server.getUrl(), profile));
  } finally {
    overrideEnv("datasetTokens", previous);
    await server.close();
  }
  const path = process.env.DATASETS_BENCH_REPORT_PATH ?? "tmp/datasets-bench.json";
  const baseline = process.env.DATASETS_BENCH_BASELINE_PATH;
  if (baseline && resolve(path) === resolve(baseline))
    throw new Error("Use a separate report path");
  const reference: unknown = baseline ? JSON.parse(await readFile(baseline, "utf8")) : undefined;
  process.stdout.write(JSON.stringify(summarizeDatasetBench(report)) + "\n");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(report));
  if (baseline) expect(datasetRegressions(report, reference)).toEqual([]);
});
