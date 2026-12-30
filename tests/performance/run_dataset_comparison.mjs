import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  readRestBenchCpuAffinity,
  startRestBenchCoordinator,
} from "./rest_api_bench_coordination.ts";
import { preferredDatabaseCpu } from "./dataset_bench_cpu.ts";
import { mkdirSync, readFileSync, writeFileSync, renameSync, statSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve, join } from "node:path";
import { cpus, freemem, loadavg, release } from "node:os";
import pg from "pg";
import {
  blockSize,
  datasetBlocks,
  datasetSchedule,
  measurementPairs,
  preparationSamples,
  validateTemplate,
  verifyTurns,
} from "./dataset_bench_schedule.ts";
import { datasetProfiles } from "./dataset_bench_report.ts";
import { datasetFailureLocation } from "./dataset_bench_evidence.ts";
import { assessDatasetRound, confirmDatasetRound } from "./dataset_bench_decision.ts";
import { verifyControls } from "./dataset_bench_controls.ts";

const template = validateTemplate(
  process.env.DATABASE_URL,
  process.env.NODE_ENV,
  process.env.DATASET_BENCH_ISOLATED,
);
if (process.argv[2] !== "--base" || !process.argv[3])
  throw new Error("Provide --base <prepared checkout>");
const roots = { base: resolve(process.argv[3]), head: process.cwd() };
const config = "tests/config/vitest.datasets-shadow-perf.config.mjs";
const official = process.argv[4] === "--gate";
const mode = official ? "gate" : "diagnostic";
const output = resolve(official ? "tmp/datasets-bench" : "tmp/datasets-shadow", randomUUID());
mkdirSync(output, { recursive: true });
console.log("Dataset diagnostics:", output);
function save(name, data) {
  const path = join(output, name + ".json");
  writeFileSync(path + ".tmp", JSON.stringify(data, null, 2));
  renameSync(path + ".tmp", path);
}
save("decision", { status: "incomplete" });
const fingerprint = (root, files) => {
  const hash = createHash("sha256");
  function visit(name) {
    const path = join(root, name);
    if (statSync(path).isDirectory()) {
      for (const file of readdirSync(path).sort()) visit(name + "/" + file);
    } else
      hash
        .update(name)
        .update("\0")
        .update(createHash("sha256").update(readFileSync(path)).digest());
  }
  files.forEach(visit);
  return hash.digest("hex");
};
const fixtures = [
  config,
  "tests/config/vitest.datasets-perf.config.mjs",
  "tests/performance/rest_api_bench_coordination.ts",
  "tests/helpers/dataset_grants.ts",
  "tests/helpers/test_server.ts",
  "tests/helpers/override_env.ts",
  "tests/setup/vitest.rate_limits.ts",
  "tests/setup/vitest.uploads_dir.ts",
  ...readdirSync("tests/performance")
    .filter((n) => n.startsWith("dataset") && n.endsWith(".ts"))
    .sort()
    .map((n) => "tests/performance/" + n),
];
const harness = fingerprint(roots.head, fixtures);
if (harness !== fingerprint(roots.base, fixtures)) throw new Error("Mismatched workload");
const source = (root) =>
  fingerprint(root, ["src", "package.json", "package-lock.json", "prisma/schema.prisma"]);
const sources = { base: source(roots.base), head: source(roots.head) };
const runner = fingerprint(roots.head, ["tests/performance/run_dataset_comparison.mjs"]);
function checkInputs() {
  if (runner !== fingerprint(roots.head, ["tests/performance/run_dataset_comparison.mjs"]))
    throw new Error("Comparison runner changed");
  for (const [side, root] of Object.entries(roots)) {
    if (source(root) !== sources[side] || fingerprint(root, fixtures) !== harness)
      throw new Error("Dataset inputs changed during comparison");
  }
}
const allPairs = datasetSchedule();
const schedule = measurementPairs(official, allPairs);
const allowedCpus = process.platform === "linux" ? readRestBenchCpuAffinity() : "unbound";
const affinity = process.platform === "linux" ? allowedCpus.match(/^\d+/)?.[0] : "unbound";
if (!affinity) throw new Error("Cannot identify a permitted CPU");
const postgresCpu = !official ? process.env.DATASET_POSTGRES_CPU : undefined;
if (postgresCpu !== undefined && postgresCpu !== preferredDatabaseCpu())
  throw new Error("Unexpected PostgreSQL CPU assignment");
save("plan", {
  runner,
  harness,
  official,
  blockSize: blockSize(mode),
  ...(official
    ? {}
    : {
        profileBlockOffsets: datasetProfiles.map((_, i) => [...datasetBlocks(i, mode).keys()]),
      }),
  preparationPerProfile: official ? 0 : preparationSamples,
  postgresCpu: postgresCpu ?? "unverified",
  sources,
  schedule,
  pairIndices: schedule.map((pair) => allPairs.indexOf(pair)),
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  cpu: cpus()[0]?.model,
  allowedCpus,
  affinity,
  release: release(),
  base: process.env.DATASET_BASE_SHA,
  head: process.env.GITHUB_SHA,
});
const admin = new pg.Client({ connectionString: template.href });
await admin.connect();
const execute = promisify(execFile);
const history = [];
async function trial(root, index, side, coordinator, url, round) {
  const run = randomUUID();
  const path = join(output, run + ".json");
  const cwd = roots[root];
  const manifest = createRequire(join(cwd, "package.json")).resolve("vitest/package.json");
  const binary = resolve(manifest, "../vitest.mjs");
  const state = { root, index, side, round, free: freemem(), load: loadavg(), start: Date.now() };
  // Drain access logs in both processes; never publish worker stdout or credentials.
  try {
    const args = [binary, "run", "--config", config];
    if (process.platform === "linux") args.unshift("-c", affinity, process.execPath);
    await execute(process.platform === "linux" ? "taskset" : process.execPath, args, {
      cwd,
      timeout: 210000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      env: {
        ...process.env,
        DATABASE_URL: url.href,
        DIRECT_URL: url.href,
        DATASETS_BENCH_REPORT_PATH: path,
        DATASET_PAIR: String(index),
        DATASET_TRIAL: run,
        DATASET_BENCH_MODE: mode,
        REST_BENCH_ISOLATED_DATABASE: "true",
        REST_BENCH_COORDINATOR_URL: coordinator.url,
        REST_BENCH_COORDINATOR_TOKEN: coordinator.token,
        REST_BENCH_COORDINATOR_LABEL: side,
      },
    });
  } catch (error) {
    if (!official) {
      const last = coordinator.coordinator.turns.findLast((turn) => turn.label === side);
      save("failure-" + run, {
        round,
        index,
        side,
        lastStage: last?.stage,
        location: datasetFailureLocation(error.stderr ?? ""),
      });
    }
    throw new Error("Dataset worker " + run + " failed (exit " + error.code + ")");
  }
  const bytes = readFileSync(path);
  const report = JSON.parse(bytes);
  if (report.run !== run || report.affinity !== affinity)
    throw new Error("Mismatched dataset trial or CPU affinity");
  history.push({
    ...state,
    end: Date.now(),
    run,
    digest: createHash("sha256").update(bytes).digest("hex"),
  });
  save("history", history);
  return report;
}

async function measurePair(pair, round) {
  const index = allPairs.indexOf(pair);
  const coordinator = await startRestBenchCoordinator(pair.reverse ? "head" : "base");
  const databases = [];
  try {
    for (const side of ["base", "head"]) {
      const database = "datasets_" + randomUUID().replaceAll("-", "") + "_test";
      await admin.query('CREATE DATABASE "' + database + '" TEMPLATE "datasets_test"');
      databases.push(database);
    }
    const tasks = ["base", "head"].map(async (side, i) => {
      const url = new URL(template);
      url.pathname = "/" + databases[i];
      const root = pair.group === "control" ? "base" : side;
      try {
        return await trial(root, index, side, coordinator, url, round);
      } catch (error) {
        coordinator.coordinator.abort(error);
        throw error;
      }
    });
    const results = await Promise.allSettled(tasks);
    for (const result of results) if (result.status === "rejected") throw result.reason;
    const { turns, completed } = coordinator.coordinator;
    if (!completed) throw new Error("Incomplete dataset coordination");
    verifyTurns(pair, turns, mode);
    save("turns-" + round + "-" + index, turns);
    console.log("Verified dataset pair", round, index, pair.group, turns.length);
    return { base: results[0].value, head: results[1].value };
  } finally {
    await coordinator.close();
    for (const database of databases) await admin.query('DROP DATABASE "' + database + '"');
  }
}

async function runRound() {
  const pairs = [];
  const round = 1 + history.length / (schedule.length * 2);
  for (const pair of schedule) pairs.push(await measurePair(pair, round));
  return pairs;
}
const rounds = [];
const seen = new Set();
let status;
try {
  status = await confirmDatasetRound(async () => {
    const pairs = await runRound();
    checkInputs();
    const assessment = assessDatasetRound(pairs, seen, official);
    rounds.push(assessment.status);
    save("round-" + rounds.length, assessment);
    save("controls-" + rounds.length, verifyControls(pairs, official));
    return assessment.status;
  });
} finally {
  await admin.end();
}
for (const { run, digest } of history) {
  const bytes = readFileSync(join(output, run + ".json"));
  if (createHash("sha256").update(bytes).digest("hex") !== digest)
    throw new Error("Trial changed during comparison");
}
checkInputs();
save("decision", { status, rounds });
console.log("Dataset diagnostic status:", status);
if (status !== "passed") process.exitCode = 2;
