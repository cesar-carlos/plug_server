import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  statSync,
  readdirSync,
  openSync,
  closeSync,
} from "node:fs";
import { createRequire } from "node:module";
import { resolve, join } from "node:path";
import { cpus, freemem, loadavg, release } from "node:os";
import pg from "pg";
import { datasetSchedule, validateTemplate } from "./dataset_bench_schedule.ts";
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
const output = resolve("tmp/datasets-shadow", randomUUID());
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
const schedule = datasetSchedule();
save("plan", {
  runner,
  harness,
  sources,
  schedule,
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  cpu: cpus()[0]?.model,
  release: release(),
  base: process.env.DATASET_BASE_SHA,
  head: process.env.GITHUB_SHA,
});
const admin = new pg.Client({ connectionString: template.href });
await admin.connect();
async function trial(root, pair) {
  const run = randomUUID();
  const database = "datasets_" + run.replaceAll("-", "") + "_test";
  const url = new URL(template);
  url.pathname = "/" + database;
  const path = join(output, run + ".json");
  const cwd = roots[root];
  const manifest = createRequire(join(cwd, "package.json")).resolve("vitest/package.json");
  const binary = resolve(manifest, "../vitest.mjs");
  await admin.query('CREATE DATABASE "' + database + '" TEMPLATE "datasets_test"');
  try {
    const log = openSync(join(output, run + ".log"), "wx");
    try {
      execFileSync(process.execPath, [binary, "run", "--config", config], {
        cwd,
        stdio: ["ignore", log, log],
        timeout: 210000,
        env: {
          ...process.env,
          DATABASE_URL: url.href,
          DIRECT_URL: url.href,
          DATASETS_BENCH_REPORT_PATH: path,
          DATASET_PAIR: String(pair),
          DATASET_TRIAL: run,
        },
      });
    } finally {
      closeSync(log);
    }
    const bytes = readFileSync(path);
    const report = JSON.parse(bytes);
    if (report.run !== run) throw new Error("Mismatched dataset trial");
    return { report, digest: createHash("sha256").update(bytes).digest("hex") };
  } finally {
    await admin.query('DROP DATABASE "' + database + '"');
  }
}
const history = [];
async function runRound() {
  const pairs = [];
  for (const [index, pair] of schedule.entries()) {
    const item = {};
    for (const side of pair.reverse ? ["head", "base"] : ["base", "head"]) {
      const root = pair.group === "control" ? "base" : side;
      const state = {
        root,
        index,
        side,
        round: Math.floor(history.length / (2 * schedule.length)) + 1,
        free: freemem(),
        load: loadavg(),
        start: Date.now(),
      };
      const { report, digest } = await trial(root, index);
      item[side] = report;
      history.push({ ...state, end: Date.now(), run: report.run, digest });
      save("history", history);
      console.log("Verified trial", history.length, root, index, side);
    }
    pairs.push(item);
  }
  return pairs;
}
const rounds = [];
const seen = new Set();
let status;
try {
  status = await confirmDatasetRound(async () => {
    const pairs = await runRound();
    checkInputs();
    const assessment = assessDatasetRound(pairs, seen);
    rounds.push(assessment.status);
    save("round-" + rounds.length, assessment);
    save("controls-" + rounds.length, verifyControls(pairs));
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
