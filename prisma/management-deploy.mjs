// Operator-only. Never run on server startup.
import "dotenv/config";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync, readdirSync } from "node:fs";
import pg from "pg";
import { expand } from "./management-expand.mjs";

const h01 = "20261222180000_h01_authority_model";
const h02 = "20261222214500_h02_access_round_tokens";
const context = "20261223102000_management_issue_context";
const expanded = [h01, h02, "20261223101000_management_active_proof", context];
const contract = "20261223113000_access_token_round_uniqueness";
// Additive, independent of access rounds. Only a subsequent deploy applies it.
const reviewedAfterContract = new Set(["20261228163000_dataset_catalog"]);
const root = new URL("./migrations/", import.meta.url);
const chain = readdirSync(root, { withFileTypes: true })
  .filter((f) => f.isDirectory())
  .map((f) => f.name)
  .sort();
const sql = (name) => readFileSync(new URL(name + "/migration.sql", root), "utf8");
const ensure = (ok, reason) => {
  if (!ok) throw new Error(reason);
};
function prisma(...args) {
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("../node_modules/prisma/build/index.js", import.meta.url)),
      "migrate",
      ...args,
    ],
    { stdio: "inherit" },
  );
  ensure(result.status === 0, "PRISMA_FAILED");
}
async function run() {
  const mode = process.argv[2];
  ensure(["expand", "deploy", "contract"].includes(mode), "INVALID_MODE");
  const url = new URL(process.env.DATABASE_URL);
  const schema = url.searchParams.get("schema") ?? "public";
  ensure(
    /^[a-z_][a-z0-9_]*$/.test(schema) &&
      !url.searchParams.has("options") &&
      !url.searchParams.has("host") &&
      !url.searchParams.has("dbname"),
    "UNSUPPORTED_CONNECTION",
  );
  const db = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 5000 });
  await db.connect();
  try {
    const query = async (text, args) => (await db.query(text, args)).rows;
    await db.query('SET search_path TO "' + schema + '"');
    await db.query(
      "SET lock_timeout='500ms'; SET statement_timeout='60s'; SET idle_in_transaction_session_timeout='10s'",
    );
    const [state] = await query(
      "SELECT pg_try_advisory_lock(802321002) AS acquired, current_database() AS db, to_regclass('client_agent_access_requests') IS NOT NULL AS installed, to_regclass('_prisma_migrations') IS NOT NULL AS tracked, to_regclass('_hub_management_expansion') IS NOT NULL AS expanding",
    );
    ensure(state.acquired, "MIGRATION_BUSY");
    const history = state.tracked
      ? await query(
          "SELECT migration_name,finished_at FROM _prisma_migrations WHERE rolled_back_at IS NULL",
        )
      : [];
    ensure(
      history.every((row) => row.finished_at),
      "UNRESOLVED_MIGRATION",
    );
    const done = new Set(history.map((row) => row.migration_name));
    if (mode === "deploy") {
      ensure(
        !state.expanding && (!state.installed || done.has(contract)),
        "USE_MANAGEMENT_EXPAND_OR_CONTRACT",
      );
      prisma("deploy");
      return;
    }
    ensure(
      schema === "public" &&
        state.installed &&
        chain.filter((name) => name < h01).every((name) => done.has(name)),
      "REQUIRE_PRE_H01_BASELINE",
    );
    if (mode === "expand") {
      ensure(state.expanding || (!done.has(h01) && !done.has(h02)), "UNEXPECTED_HISTORY");
      await expand(db, sql(h01) + "\n" + sql(expanded[2]) + "\n" + sql(context), state.expanding);
      for (const name of expanded) if (!done.has(name)) prisma("resolve", "--applied", name);
      console.log("EXPANDED — route to the H02 bridge, drain the legacy writers, then contract.");
      return;
    }
    ensure(
      expanded.every((name) => done.has(name)) &&
        process.env.MCP_MANAGEMENT_LEGACY_WRITERS_DRAINED === state.db,
      "REQUIRE_DRAINED_LEGACY_WRITERS",
    );
    ensure(
      done.has(contract) ||
        (chain.includes(contract) &&
          chain.every((name) => name <= contract || reviewedAfterContract.has(name))),
      "REVIEW_NEW_MIGRATIONS",
    );
    if (!done.has(contract)) {
      const [index] = await query(
        "SELECT indisvalid,indisunique,pg_get_indexdef(indexrelid) AS def FROM pg_index WHERE indexrelid=to_regclass('client_agent_access_approval_tokens_request_id_round_id_key')",
      );
      ensure(
        index?.indisvalid &&
          index.indisunique &&
          index.def.endsWith(
            " ON public.client_agent_access_approval_tokens USING btree (request_id, round_id)",
          ),
        "REQUIRE_VALID_ROUND_INDEX",
      );
      await db.query(sql(contract));
      prisma("resolve", "--applied", contract);
    }
    if (state.expanding) {
      await db.query(`BEGIN;
     DROP TRIGGER IF EXISTS hub_legacy_token_round ON client_agent_access_approval_tokens;
     DROP FUNCTION IF EXISTS public.hub_legacy_token_round();
     DROP TABLE _hub_management_expansion;
     COMMIT`);
    }
    console.log("CONTRACTED");
  } finally {
    await db.end();
  }
}
run().catch((error) => {
  const reason = /^[A-Z_]+$/.test(error.message)
    ? error.message
    : /^[A-Z0-9]{5}$/.test(error.code)
      ? error.code
      : "FAILED";
  console.error("Migration stopped:", reason);
  process.exitCode = 1;
});
