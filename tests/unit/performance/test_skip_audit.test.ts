import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

it.each([
  ["tests/integration/desktop_bootstrap.integration.test.ts", "pending", 0],
  ["tests/unit/new_feature.test.ts", "pending", 1],
  ["tests/integration/desktop_bootstrap.integration.test.ts", "todo", 1],
  ["tests/integration/agent_session_policy.integration.test.ts", "skipped", 0],
  ["tests/integration/agent_session_policy.integration.test.ts", "skipped", 1, "--require-all"],
])("audits %s with status %s (#%#)", (name, status, expected, mode = "") => {
  const directory = mkdtempSync(join(tmpdir(), "test-skip-audit-"));
  try {
    const file = join(directory, "results.json");
    writeFileSync(
      file,
      JSON.stringify({
        success: true,
        numFailedTests: 0,
        numFailedTestSuites: 0,
        numTodoTests: 0,
        numTotalTests: 1,
        numPassedTests: 0,
        numPendingTests: 1,
        testResults: [
          {
            name,
            status: "passed",
            assertionResults: [
              {
                failureMessages: [],
                fullName: name.includes("desktop_bootstrap")
                  ? "should cold boot and restart the native AppInitializer, UI, DPAPI and production RPC in a private profile"
                  : "Agent session policy (reject_active) should retain only the original proof through repeated refresh and reconnect",
                status,
              },
            ],
          },
        ],
      }),
    );
    const result = spawnSync(
      process.execPath,
      [resolve("scripts/check-test-skips.mjs"), file, ...(mode ? [mode] : [])],
      {
        encoding: "utf8",
      },
    );
    expect(result.status, result.stderr).toBe(expected);
    if (expected === 0)
      expect(result.stdout).toContain(
        name.includes("desktop_bootstrap")
          ? "Native agent fixtures (Windows)"
          : "PostgreSQL agent recovery and provisional cleanup",
      );
    else expect(result.stderr).toContain("no execution owner");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
