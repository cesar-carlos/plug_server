import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { cases } = JSON.parse(
  readFileSync(new URL("./management-skip-evidence.json", import.meta.url), "utf8"),
);
const run = (items, strict = false) => {
  const dir = mkdtempSync(join(tmpdir(), "hub-audit-"));
  try {
    const file = join(dir, "report.json");
    writeFileSync(
      file,
      JSON.stringify({
        testResults: items.map((item) => ({
          name: item.file,
          assertionResults: [{ status: item.status ?? "skipped", fullName: item.test }],
        })),
      }),
    );
    return spawnSync(
      process.execPath,
      ["scripts/check-test-skips.mjs", file, ...(strict ? ["--require-all"] : [])],
      { encoding: "utf8" },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
test("reports reviewed cases as pending evidence and accepts Windows paths", () => {
  const result = run(
    cases.map((c) => ({ ...c, file: "D:\\app\\" + c.file.replaceAll("/", "\\") })),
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
