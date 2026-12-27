import { readFileSync } from "node:fs";

// Every optional suite has an owning execution stage; new skips require an explicit decision.
const owners = {
  "tests/integration/admin_activity.integration.test.ts": "PostgreSQL global administration",
  "tests/integration/admin_directory.integration.test.ts": "PostgreSQL global administration",
  "tests/contract/agent_communication_docs.contract.test.ts": "Dart contract matrix (main)",
  "tests/contract/columnar_agent.contract.test.ts": "Dart contract matrix",
  "tests/contract/plug_agente_optional.contract.test.ts": "Dart contract matrix",
  "tests/contract/socket_agent_inbound_fixtures.contract.test.ts": "Dart contract matrix",
  "tests/integration/agent_dart_socket_bridge.integration.test.ts": "Dart contract matrix",
  "tests/integration/agent_session_policy.integration.test.ts":
    "PostgreSQL agent recovery and provisional cleanup",
  "tests/integration/sql_operation_dart_transport.integration.test.ts":
    "Dart main SQL transport/recovery step",
  "tests/integration/sql_operation_dart_recovery.integration.test.ts":
    "Dart main SQL transport/recovery step",
  "tests/integration/desktop_bootstrap.integration.test.ts": "Native agent fixtures (Windows)",
  "tests/integration/configured_desktop_bootstrap.integration.test.ts":
    "Native agent fixtures (Windows)",
  "tests/integration/infrastructure/repositories/rest_read_projections.integration.test.ts":
    "PostgreSQL read projections step",
  "tests/integration/redis_chaos.integration.test.ts": "Isolated Redis disconnect/recovery step",
};
const load = (file) => JSON.parse(readFileSync(file, "utf8"));
const { cases, tasks, required, q01 } = load(
  new URL("./management-skip-evidence.json", import.meta.url),
);
const separate = load(new URL("./separate-test-stages.json", import.meta.url));
const [reportFile = "tmp/test-results.json", mode, pairedFile, ...extra] = process.argv.slice(2);
const stageSuites = {
  admin: ["admin_activity", "admin_directory"],
  recovery: ["agent_session_policy", "agent_installation"],
  projections: ["infrastructure/repositories/rest_read_projections"],
  chaos: ["redis_chaos"],
};
// This suite runs in both profiles. Its presence is required without authorizing a skip.
const recoveryCase = {
  file: "tests/integration/agent_installation.integration.test.ts",
  test: "recovers only the original owner's offline ID, fences stale tokens and preserves the catalog",
};
const strictStage = mode === "--require-all" ? pairedFile : undefined;
const verify = mode === "--verify-management";
if (
  extra.length ||
  (verify
    ? !pairedFile
    : (mode && mode !== "--require-all") ||
      (strictStage !== undefined && !Object.hasOwn(stageSuites, strictStage)))
)
  throw new Error("Expected report [--require-all [stage] | --verify-management q01-report]");
const keyOf = ({ file, test }) => JSON.stringify([file, test]);
const pending = new Map();
const staged = new Map();
const mandatory = new Map();
const add = (map, entry, description) => {
  const key = keyOf(entry);
  if (
    !entry.file?.startsWith("tests/") ||
    !entry.test?.trim() ||
    !description?.trim() ||
    pending.has(key) ||
    staged.has(key) ||
    mandatory.has(key)
  )
    throw new Error("Invalid or duplicate evidence entry: " + key);
  map.set(key, description);
};
for (const item of cases) {
  if (!item.task.includes("/") || !tasks[item.task]?.trim())
    throw new Error("Missing task or evidence");
  add(pending, item, item.task + " — " + tasks[item.task]);
}
for (const [file, tests] of Object.entries(separate))
  for (const test of tests) add(staged, { file, test }, owners[file]);
add(staged, q01, q01.task);
for (const item of required) add(mandatory, item, item.tasks.join(", "));

const root = process.cwd().replaceAll("\\", "/") + "/";
const suiteName = (value) => {
  const name = value.replaceAll("\\", "/");
  const file = name.startsWith(root) ? name.slice(root.length) : name;
  if (
    !file.startsWith("tests/") ||
    file.split("/").some((part) => !part || part === ".." || part === ".")
  )
    throw new Error("Unexpected test path: " + file);
  return file;
};

function checkOrigin(test, stage) {
  const expected = {
    sha: process.env.GITHUB_SHA,
    run: process.env.GITHUB_RUN_ID,
    attempt: process.env.GITHUB_RUN_ATTEMPT,
    job: process.env.GITHUB_JOB,
    stage,
  };
  if (
    !/^[a-f0-9]{40}$/.test(expected.sha ?? "") ||
    !/^\d+$/.test(expected.run ?? "") ||
    !/^\d+$/.test(expected.attempt ?? "") ||
    !expected.job ||
    Object.entries(expected).some(([k, v]) => test.meta?.hubEvidence?.[k] !== v)
  )
    throw new Error("Missing or mismatched run evidence for " + stage + ": " + test.fullName);
}

function audit(report, stage) {
  if (
    report.success !== true ||
    report.numFailedTests !== 0 ||
    report.numFailedTestSuites !== 0 ||
    report.numTodoTests !== 0 ||
    !Array.isArray(report.testResults) ||
    !report.testResults.length
  )
    throw new Error("Missing or unsuccessful Vitest report");
  const suites = new Set(),
    seen = new Set();
  const expectedFiles = strictStage
    ? stageSuites[strictStage].map((name) => "tests/integration/" + name + ".integration.test.ts")
    : undefined;

  let passed = 0,
    skipped = 0;
  for (const suite of report.testResults) {
    const file = suiteName(suite.name);
    if (
      suite.status !== "passed" ||
      suite.message ||
      suites.has(file) ||
      !Array.isArray(suite.assertionResults) ||
      !suite.assertionResults.length
    )
      throw new Error("Empty, failed or duplicate suite: " + file);
    if (expectedFiles && !expectedFiles.includes(file))
      throw new Error("Wrong suite for " + strictStage);
    suites.add(file);
    for (const test of suite.assertionResults) {
      const key = keyOf({ file, test: test.fullName });
      if (
        !test.fullName?.trim() ||
        !Array.isArray(test.failureMessages) ||
        test.failureMessages.length
      )
        throw new Error("Invalid assertion: " + key);
      if (stage === "q01" && key !== keyOf(q01))
        throw new Error("Unexpected Q01 assertion: " + key);
      // Parameterized tests may share display names. Evidence must always be unique.
      if (strictStage || staged.has(key) || pending.has(key) || mandatory.has(key)) {
        if (seen.has(key)) throw new Error("Duplicate evidence: " + key);
        seen.add(key);
      }
      if (test.status === "passed") {
        if (strictStage || stage === "q01" || (verify && mandatory.has(key)))
          checkOrigin(test, stage);
        if (verify && stage === "full" && (key === keyOf(q01) || pending.has(key)))
          throw new Error("Unexpected change of evidence stage: " + key);
        passed++;
        continue;
      }
      if (
        !["pending", "skipped"].includes(test.status) ||
        stage === "q01" ||
        mode === "--require-all" ||
        (!pending.has(key) && !staged.has(key))
      )
        throw new Error("Invalid status or no execution owner: " + test.status + " " + key);
      skipped++;
      if (pending.has(key)) console.log("Pending evidence: " + pending.get(key));
      else console.log("Separate stage: " + test.fullName + " — " + staged.get(key));
    }
  }
  if (
    report.numTotalTests !== passed + skipped ||
    report.numPassedTests !== passed ||
    report.numPendingTests !== skipped
  )
    throw new Error("Inconsistent Vitest counts");
  if (strictStage === "recovery" && !seen.has(keyOf(recoveryCase)))
    throw new Error("Missing installation recovery case");
  if (expectedFiles)
    for (const file of expectedFiles) {
      if (!suites.has(file)) throw new Error("Missing suite: " + file);
      for (const test of separate[file] ?? [])
        if (!seen.has(keyOf({ file, test }))) throw new Error("Missing staged test: " + test);
    }
  if (verify) {
    const expected =
      stage === "q01" ? [keyOf(q01)] : [...mandatory.keys(), ...pending.keys(), keyOf(q01)];
    for (const key of expected) if (!seen.has(key)) throw new Error("Missing evidence: " + key);
  }
}
audit(load(reportFile), strictStage ?? "full");
if (verify) {
  audit(load(pairedFile), "q01");
  console.log(
    "Management evidence verified: " +
      mandatory.size +
      " required tests, Q01 on PostgreSQL, " +
      pending.size +
      " external cases pending.",
  );
}
