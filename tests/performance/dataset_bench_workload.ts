import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { io } from "socket.io-client";
import request from "supertest";
import { expect } from "vitest";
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
import {
  datasetProfiles,
  samples as defaultSamples,
  warmups as defaultWarmups,
  type DatasetBenchReport,
  type DatasetProfile,
} from "./dataset_bench_report";

const target = new URL(env.databaseUrl);
if (
  env.nodeEnv !== "test" ||
  env.persistenceMode !== "prisma" ||
  env.emailSenderMode !== "noop" ||
  target.hostname !== "127.0.0.1" ||
  !(
    target.pathname === "/datasets_test" ||
    (process.env.DATASET_BENCH_ISOLATED === "true" &&
      /^\/datasets_[a-f0-9]{32}_test$/.test(target.pathname))
  ) ||
  target.search
)
  throw new Error("Use a disposable loopback datasets_test database");

const parameters = { CodEmpresa: 1, DataInicial: "2026-12-01", DataFinal: "2027-01-01" };
const identityHash = "a".repeat(64);
const email = (): string => randomUUID() + "@example.test";

interface Fixture {
  agentId: string;
  token: string;
  jwt: string;
  credential: string;
  tokens: ReturnType<typeof parseDatasetTokens>;
}

async function seed({ dataset, grants }: DatasetProfile): Promise<Fixture> {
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
  const tokens = parseDatasetTokens(
    JSON.stringify([{ agentId, ownerId: owner.id, clientId, identityHash, token }]),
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
  return { agentId, token, jwt, credential, tokens };
}

export interface DatasetProbe {
  start(at: number): void;
  agent(): void;
  page(at: number): void;
}

// Small synthetic tables are scanned completely by ANALYZE. Check the actual
// clone, including grants added since the previous profile, before timing.
async function analyzeFixtures(expectedGrants?: number): Promise<void> {
  await db.$executeRaw`ANALYZE users, agents, agent_identities, clients,
    client_agent_accesses, dataset_credentials, datasets, dataset_publications, dataset_grants`;
  const rows = await db.$queryRaw<{ ready: boolean; grants: number }[]>`
    SELECT count(*) = 9 AND bool_and(reltuples > 0)
      AND min(reltuples) FILTER (WHERE relname = 'dataset_grants')
        = (SELECT count(*) FROM dataset_grants) AS ready,
      (SELECT count(*)::int FROM dataset_grants) AS grants
    FROM pg_class
    WHERE oid IN ('users'::regclass, 'agents'::regclass, 'agent_identities'::regclass,
      'clients'::regclass, 'client_agent_accesses'::regclass, 'dataset_credentials'::regclass,
      'datasets'::regclass, 'dataset_publications'::regclass, 'dataset_grants'::regclass)`;
  assert.equal(rows[0]?.ready, true, "Missing or stale dataset planner statistics before warmup");
  if (expectedGrants !== undefined)
    assert.equal(rows[0]?.grants, expectedGrants, "Incomplete diagnostic grant population");
}

// Keep the clone contents independent of which workload is timed first.
export async function prepareDiagnostic(): Promise<Fixture[]> {
  const fixtures: Fixture[] = [];
  for (const profile of datasetProfiles) fixtures.push(await seed(profile));
  await analyzeFixtures(datasetProfiles.reduce((sum, p) => sum + p.grants, 0));
  return fixtures;
}

interface MeasurementOptions {
  fixture?: Fixture;
  probe?: DatasetProbe;
  warmups?: number;
  samples?: number;
  turns?: { stages: ReadonlyMap<number, string>; wait: (stage: string) => Promise<void> };
}

export async function measure(
  base: string,
  profile: DatasetProfile,
  options: MeasurementOptions = {},
): Promise<DatasetBenchReport["profiles"][number]> {
  const { dataset, pageSize } = profile;
  const { fixture, probe, warmups = defaultWarmups, samples = defaultSamples, turns } = options;
  const { agentId, token, jwt, credential, tokens } = fixture ?? (await seed(profile));
  overrideEnv("datasetTokens", tokens);
  if (turns && !fixture) await analyzeFixtures();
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
      const ready = (): void => finish();
      const failure = (): void => finish("Dataset agent connection failed");
      const rejected = (): void => finish("Dataset agent registration rejected");
      function finish(error?: string): void {
        socket.off(event, ready);
        socket.off("connect_error", failure);
        socket.off("disconnect", failure);
        socket.off("agent:register_error", rejected);
        if (error) reject(new Error(error));
        else resolve();
      }
      socket.once(event, ready);
      socket.once("connect_error", failure);
      socket.once("disconnect", failure);
      socket.once("agent:register_error", rejected);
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
    probe?.agent();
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
    // The last primed agent can be first in the timed rotation. Client-side
    // disconnect returns before the hub removes its previous registration.
    if (fixture) await expect.poll(() => agentRegistry.isRegistered(agentId)).toBe(false);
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
      const stage = turns?.stages.get(index);
      if (turns && stage !== undefined) await turns.wait(stage);
      const start = performance.now();
      probe?.start(start);
      const first = await read();
      const cursor: unknown = first.body.data.pagination.nextCursor;
      assert.ok(typeof cursor === "string" && cursor.length === 43 && cursor !== native);
      probe?.page(performance.now());
      const last = await read(cursor);
      const elapsed = performance.now() - start;
      probe?.page(start + elapsed);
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
    // Do not seed the next profile while the other process is still timing this one.
    if (turns) {
      const barrier = turns.stages.get(warmups + samples);
      assert.ok(barrier, "Missing dataset profile barrier");
      await turns.wait(barrier);
    }
    return { ...profile, extractionMs, rows, dispatches: ids.size - warmups * 2 };
  } finally {
    socket.disconnect();
  }
}
