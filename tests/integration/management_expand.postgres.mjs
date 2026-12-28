import assert from "node:assert/strict";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, cpSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import pg from "pg";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";

delete process.env.MCP_MANAGEMENT_LEGACY_WRITERS_DRAINED;
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, "127.0.0.1");
assert.match(url.pathname, /^\/gestao_stage[0-9]*_test$/);
assert.equal(url.search, "");
function invoke(args, failure) {
  const result = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 45000 });
  if (failure) {
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(failure), result.stderr);
  } else assert.equal(result.status, 0, result.stderr);
}
function stage(mode, failure) {
  invoke(["prisma/management-deploy.mjs", mode], failure);
}
function rejectUnknownMigration() {
  // Keep the reviewed catalog last so checking only the final name cannot pass.
  const dir = mkdtempSync(resolve("tmp-hub-migration-"));
  try {
    for (const file of ["management-deploy.mjs", "management-expand.mjs"])
      cpSync(join("prisma", file), join(dir, file));
    cpSync("prisma/migrations", join(dir, "migrations"), { recursive: true });
    mkdirSync(join(dir, "migrations", "20261224120000_unreviewed"));
    invoke([join(dir, "management-deploy.mjs"), "contract"], "REVIEW_NEW_MIGRATIONS");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
async function contractWithLiveWriter(db) {
  const requireBridge = createRequire(
    resolve("../plug_worktrees/plug_server/gestao-bridge-h02/dist/app.js"),
  );
  const { prismaClient } = requireBridge("./infrastructure/database/prisma/client");
  const { PrismaPendingClientAgentAccessWriter } = requireBridge(
    "./infrastructure/persistence/prisma_pending_client_agent_access.writer",
  );
  const { PrismaClientAgentAccessApprovalTokenRepository } = requireBridge(
    "./infrastructure/repositories/prisma_client_agent_access_approval_token.repository",
  );
  const { PrismaClientAgentAccessApprovalTxn } = requireBridge(
    "./infrastructure/persistence/prisma_client_agent_access_approval_txn",
  );
  const writer = new PrismaPendingClientAgentAccessWriter();
  const tokens = new PrismaClientAgentAccessApprovalTokenRepository();
  const decisions = new PrismaClientAgentAccessApprovalTxn();
  const now = new Date();
  const request = {
    id: "601",
    clientId: "c",
    agentId: "601",
    status: "pending",
    requestedAt: now,
    retryCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  const code = (id) => ({
    id,
    requestId: request.id,
    expiresAt: new Date(Date.now() + 3600000),
    createdAt: now,
  });
  let sequence = 0;
  const write = async () => {
    const token = code("probe-" + ++sequence);
    if (sequence % 2 === 1) await writer.writePendingRequests([{ request, token }]);
    else await tokens.save(token);
    const active = await db.query(
      "SELECT t.id FROM client_agent_access_approval_tokens t JOIN client_agent_access_requests r ON r.id=t.request_id AND r.round_id=t.round_id WHERE r.id='601'",
    );
    assert.deepEqual(active.rows, [{ id: token.id }]);
  };
  try {
    await write();
    await write();
    const child = spawn(process.execPath, ["prisma/management-deploy.mjs", "contract"], {
      stdio: "inherit",
      timeout: 45000,
    });
    const done = once(child, "exit");
    let during = 0;
    try {
      while (child.exitCode === null && child.signalCode === null) {
        const locked = await db.query(
          "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND classid=0 AND objid=802321002 AND granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())) AS active",
        );
        await write();
        if (locked.rows[0].active) during++;
        await delay(15);
      }
    } finally {
      const [status] = await done;
      assert.equal(status, 0);
    }
    assert.ok(during > 0, "must exercise the writer while the migrator owns the advisory lock");
    await write();
    await write();
    // Reopen a rejected request after the index is gone. The bridge must
    // not authorize, expire or remove the current round via an older code.
    if (sequence % 2 === 1) await write();
    const oldCode = "probe-" + sequence;
    const snapshot = async () =>
      (
        await db.query(
          "SELECT round_id,revision,status FROM client_agent_access_requests WHERE id='601'",
        )
      ).rows[0];
    const before = await snapshot();
    await db.query(
      "UPDATE client_agent_access_requests SET status='rejected',decided_at=now() WHERE id='601'",
    );
    await write();
    const after = await snapshot();
    assert.equal(after.revision, before.revision + 1);
    assert.notEqual(after.round_id, before.round_id);
    assert.equal(await tokens.findById(oldCode), null);
    assert.equal(await tokens.findReviewSummaryById(oldCode), null);
    const previous = (
      await db.query(
        "SELECT id FROM client_agent_access_approval_tokens WHERE request_id='601' AND round_id=$1",
        [before.round_id],
      )
    ).rows[0];
    assert.equal(previous.id, oldCode);
    assert.equal(
      await decisions.rejectPendingAndConsumeToken({
        requestId: "601",
        decidedAt: now,
        consumeTokenId: previous.id,
      }),
      false,
    );
    await db.query(
      "UPDATE client_agent_access_approval_tokens SET created_at=now()-interval '2 days',expires_at=now()-interval '1 day' WHERE id=$1",
      [previous.id],
    );
    const { PrismaClientAgentAccessRequestRepository } = requireBridge(
      "./infrastructure/repositories/prisma_client_agent_access_request.repository",
    );
    await new PrismaClientAgentAccessRequestRepository().setStatus("601", "expired", {
      expiredCode: previous.id,
    });
    assert.deepEqual(await snapshot(), after);
    const input = { requestId: "601", clientId: "c", agentId: "601", approvedAt: now };
    assert.equal(
      await decisions.approvePendingAndGrantAccess({ ...input, consumeTokenId: "probe-1" }),
      false,
    );
    assert.equal(
      await decisions.approvePendingAndGrantAccess({
        ...input,
        consumeTokenId: "probe-" + sequence,
      }),
      true,
    );
    console.log({ writes: sequence, during });
  } finally {
    await prismaClient.$disconnect();
  }
}

test("H01/H02 expansion preserves legacy upserts, rejects active cutover and retains older rounds", async () => {
  const db = new pg.Client({ connectionString: url.href });
  await db.connect();
  try {
    const { rows } = await db.query("SELECT count(*) FROM pg_tables WHERE schemaname='public'");
    assert.equal(rows[0].count, "0", "Use a new, empty local PostgreSQL fixture");
    const dir = mkdtempSync(resolve("tmp-hub-migration-"));
    try {
      const location = join(dir, "prisma.config.ts");
      writeFileSync(
        location,
        `import {defineConfig,env} from "prisma/config"; export default defineConfig({schema:"../prisma/schema.prisma",migrations:{path:"migrations"},datasource:{url:env("DATABASE_URL")}});`,
      );
      for (const name of readdirSync("prisma/migrations")) {
        if (name === "migration_lock.toml" || name < "20261222180000")
          cpSync(join("prisma/migrations", name), join(dir, "migrations", name), {
            recursive: true,
          });
      }
      invoke(["node_modules/prisma/build/index.js", "migrate", "deploy", "--config", location]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    await db.query(`
 INSERT INTO users (id,email,password_hash) VALUES ('u','u@fixture.test','x');
 INSERT INTO clients (id,user_id,email,password_hash,name,last_name,updated_at) VALUES ('c','u','c@fixture.test','x','a','b',now());
 INSERT INTO agents (agent_id,name,updated_at) SELECT n::text,'a',now() FROM generate_series(1,602)n;
 INSERT INTO client_agent_access_requests (id,client_id,agent_id,updated_at) SELECT agent_id,'c',agent_id,now() FROM agents WHERE agent_id<>'602';
 INSERT INTO client_agent_access_approval_tokens (id,request_id,expires_at) SELECT id,id,now()+interval '1 hour' FROM client_agent_access_requests;
 `);
    const storage = async () =>
      (await db.query("SELECT pg_relation_filenode('client_agent_access_requests') AS oid")).rows[0]
        .oid;
    const original = await storage();
    stage("deploy", "USE_MANAGEMENT_EXPAND_OR_CONTRACT");
    await db.query("BEGIN; LOCK TABLE clients IN ACCESS SHARE MODE");
    stage("expand", "55P03");
    await db.query("ROLLBACK");
    stage("expand");
    assert.equal(await storage(), original);
    stage("deploy", "USE_MANAGEMENT_EXPAND_OR_CONTRACT");
    stage("contract", "REQUIRE_DRAINED_LEGACY_WRITERS");
    await db.query(`
 INSERT INTO client_agent_access_requests(id,client_id,agent_id,updated_at) VALUES ('602','c','602',now());
 INSERT INTO client_agent_access_approval_tokens(id,request_id,expires_at) VALUES ('x','602',now()+interval '1 hour');
 INSERT INTO client_agent_access_approval_tokens(id,request_id,expires_at) VALUES ('y','602',now()+interval '1 hour') ON CONFLICT(request_id) DO UPDATE SET id=excluded.id;
 `);
    stage("expand");
    const matching = await db.query(
      "SELECT count(*) FROM client_agent_access_approval_tokens t JOIN client_agent_access_requests r ON r.id=t.request_id AND r.round_id=t.round_id",
    );
    assert.equal(matching.rows[0].count, "602");
    process.env.MCP_MANAGEMENT_LEGACY_WRITERS_DRAINED = url.pathname.slice(1);
    rejectUnknownMigration();
    const catalogTables = async () =>
      (
        await db.query(`SELECT tablename FROM pg_tables WHERE schemaname='public'
        AND tablename IN ('datasets','dataset_credentials','dataset_publications','dataset_grants')`)
      ).rowCount;
    await contractWithLiveWriter(db);
    assert.equal(await catalogTables(), 0);
    stage("deploy");
    assert.equal(await catalogTables(), 4);
    await db.query(`UPDATE client_agent_access_requests SET round_id=gen_random_uuid() WHERE id='602';
 INSERT INTO client_agent_access_approval_tokens(id,request_id,expires_at,round_id)
 SELECT 'z',id,now()+interval '1 hour',round_id FROM client_agent_access_requests WHERE id='602'`);
    assert.equal(
      (
        await db.query(
          "SELECT count(*) FROM client_agent_access_approval_tokens WHERE request_id='602'",
        )
      ).rows[0].count,
      "2",
    );
  } finally {
    await db.end();
  }
});
