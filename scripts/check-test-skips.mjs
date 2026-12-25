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
// Match individual reviewed cases. A pending evidence task does not certify a gate.
const management = JSON.parse(
  readFileSync(new URL("./management-skip-evidence.json", import.meta.url), "utf8"),
);
const approved = new Map();
for (const { file, test, task } of management.cases) {
  const evidence = management.tasks[task];
  if (!file || !test || !evidence?.trim() || !task.includes("/"))
    throw new Error("Missing task or evidence");
  const key = file + "\n" + test;
  if (approved.has(key)) throw new Error("Duplicate management skip");
  approved.set(key, task + " — " + evidence);
}
const consumed = new Set();
const report = JSON.parse(readFileSync(process.argv[2] ?? "tmp/test-results.json", "utf8"));
if (!Array.isArray(report.testResults) || report.testResults.length === 0)
  throw new Error("Missing test results; cannot audit skipped tests");
let unexpected = 0;
for (const suite of report.testResults) {
  const name = suite.name.replaceAll("\\", "/");
  const path = Object.keys(owners).find((entry) => name === entry || name.endsWith(`/${entry}`));
  for (const test of suite.assertionResults) {
    if (!["pending", "skipped", "todo", "disabled"].includes(test.status)) continue;
    const key =
      (name.startsWith("tests/") ? name : name.slice(name.lastIndexOf("/tests/") + 1)) +
      "\n" +
      test.fullName;
    const task = approved.get(key);
    if (
      task &&
      !consumed.has(key) &&
      !process.argv.includes("--require-all") &&
      (test.status === "pending" || test.status === "skipped")
    ) {
      consumed.add(key);
      console.log("Pending evidence: " + task);
    } else if (process.argv.includes("--require-all") || !path || test.status === "todo") {
      console.error(`Unexpected ${test.status}: ${name}: ${test.fullName}`);
      unexpected++;
    } else {
      console.log(`Skipped: ${test.fullName} — covered by ${owners[path]}`);
    }
  }
}
if (unexpected) throw new Error(`${unexpected} test skips have no execution owner`);
