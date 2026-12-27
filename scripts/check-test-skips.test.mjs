import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { cases, required, q01 } = JSON.parse(
  readFileSync(new URL("./management-skip-evidence.json", import.meta.url), "utf8"),
);
const runEnv = {
  GITHUB_SHA: "a".repeat(40),
  GITHUB_RUN_ID: "123",
  GITHUB_RUN_ATTEMPT: "2",
  GITHUB_JOB: "test-and-build",
};
const reportFor = (items) => ({
  success: true,
  numFailedTests: 0,
  numFailedTestSuites: 0,
  numTodoTests: 0,
  numTotalTests: items.length,
  numPassedTests: items.filter((x) => x.status === "passed").length,
  numPendingTests: items.filter((x) => x.status !== "passed").length,
  testResults: [...new Set(items.map((x) => x.file))].map((file) => ({
    status: "passed",
    name: file,
    assertionResults: items
      .filter((x) => x.file === file)
      .map((x) => ({
        status: x.status ?? "skipped",
        fullName: x.test,
        failureMessages: [],
        meta: x.meta,
      })),
  })),
});
const run = (items, strict = false, mutate = () => {}, paired) => {
  const dir = mkdtempSync(join(tmpdir(), "hub-audit-"));
  try {
    const file = join(dir, "report.json");
    const report = reportFor(items);
    mutate(report);
    writeFileSync(file, JSON.stringify(report));
    const pairedFile = join(dir, "q01.json");
    if (paired) writeFileSync(pairedFile, JSON.stringify(paired));
    return spawnSync(
      process.execPath,
      [
        "scripts/check-test-skips.mjs",
        file,
        ...(strict ? ["--require-all"] : []),
        ...(typeof strict === "string" ? [strict] : []),
        ...(paired ? ["--verify-management", pairedFile] : []),
      ],
      { encoding: "utf8", env: { ...process.env, ...runEnv } },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
test("reports reviewed cases as pending evidence and accepts Windows paths", () => {
  const result = run(
    cases.map((c) => ({ ...c, file: join(process.cwd(), c.file).replaceAll("/", "\\") })),
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.split("Pending evidence:").length - 1, cases.length);
});
test("rejects new skips even in a reviewed file, wrong file, duplicates, TODOs and strict mode", () => {
  const c = cases[0];
  for (const items of [
    [{ ...c, test: c.test + " extra" }],
    [{ ...c, file: "tests/other.ts" }],
    [c, c],
    [{ ...c, status: "todo" }],
    [{ ...c, status: "disabled" }],
  ])
    assert.equal(run(items).status, 1);
  assert.equal(run([c], true).status, 1);
  assert.equal(run([{ ...c, status: "passed" }], true).status, 0);
});

test("rejects false green reports, failures, unknown statuses and unrelated skips in owned files", () => {
  const item = {
    file: "tests/integration/agent_session_policy.integration.test.ts",
    test: "unexpected",
    status: "passed",
  };
  for (const mutate of [
    (r) => (r.success = false),
    (r) => (r.numFailedTests = 1),
    (r) => (r.numFailedTestSuites = 1),
    (r) => (r.numPassedTests = 0),
    (r) => (r.testResults[0].status = "failed"),
    (r) => (r.testResults[0].assertionResults = []),
    (r) => (r.testResults[0].assertionResults[0].failureMessages = ["failure"]),
    (r) => (r.testResults[0].assertionResults[0].status = "unknown"),
    (r) => (r.testResults[0].assertionResults[0].status = "failed"),
  ])
    assert.equal(run([item], true, mutate).status, 1, String(mutate));
  assert.equal(run([{ ...item, status: "skipped" }]).status, 1);
});

const passed = (entry, stage) => ({
  ...entry,
  status: "passed",
  meta: {
    hubEvidence: {
      sha: runEnv.GITHUB_SHA,
      run: "123",
      attempt: "2",
      job: "test-and-build",
      stage,
    },
  },
});

test("accepts only the exact executed management cases and Q01 from this job and attempt", () => {
  const main = [...cases, q01, ...required.map((x) => passed(x, "full"))];
  const target = passed(q01, "q01");
  const check = (items = [target], full = main, modify = () => {}) => {
    const paired = reportFor(items);
    modify(paired);
    return run(full, false, undefined, paired);
  };
  const success = check();
  assert.equal(success.status, 0, success.stderr);
  assert.equal(success.stdout.split("Pending evidence:").length - 1, cases.length);
  for (const items of [
    [],
    [target, target],
    [{ ...target, file: "tests/unrelated.ts" }],
    [{ ...target, file: "elsewhere/" + target.file }],
    [{ ...target, test: target.test + " other" }],
    [{ ...target, status: "skipped" }],
    [{ ...target, status: "failed" }],
    [{ ...target, meta: {} }],
    [target, passed(required[0], "q01")],
  ])
    assert.equal(check(items).status, 1);
  for (const [field, value] of Object.entries({
    sha: "b".repeat(40),
    run: "456",
    attempt: "3",
    job: "other",
    stage: "full",
  })) {
    const stale = structuredClone(target);
    stale.meta.hubEvidence[field] = value;
    assert.equal(check([stale]).status, 1, field);
  }
  for (const full of [
    main.slice(1),
    main.slice(0, -1),
    [...main, main.at(-1)],
    [...main.slice(0, -1), passed(required.at(-1), "q01")],
  ])
    assert.equal(check(undefined, full).status, 1);
  for (const mutate of [
    (r) => (r.success = false),
    (r) => (r.testResults[0].status = "failed"),
    (r) => (r.testResults[0].assertionResults = []),
  ])
    assert.equal(check(undefined, undefined, mutate).status, 1);
});

test("requires the actual PostgreSQL and Redis cases from their named stages", () => {
  const separate = JSON.parse(
    readFileSync(new URL("./separate-test-stages.json", import.meta.url), "utf8"),
  );
  const installation = {
    file: "tests/integration/agent_installation.integration.test.ts",
    test: "recovers only the original owner's offline ID, fences stale tokens and preserves the catalog",
  };
  for (const [stage, match] of Object.entries({
    admin: /\/admin_/,
    recovery: /agent_session_policy/,
    projections: /rest_read_projections/,
    chaos: /redis_chaos/,
  })) {
    const entries = Object.entries(separate)
      .filter(([file]) => match.test(file))
      .flatMap(([file, tests]) => tests.map((test) => passed({ file, test }, stage)));
    if (stage === "recovery") entries.push(passed(installation, stage));
    const result = run(entries, stage);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(run(entries.slice(1), stage).status, 1);
    assert.equal(
      run([...entries.slice(0, -1), { ...entries.at(-1), test: "another case" }], stage).status,
      1,
    );
    assert.equal(run([passed(entries[0], "full"), ...entries.slice(1)], stage).status, 1);
    assert.equal(run([entries[0], ...entries], stage).status, 1);
  }
});
