// The bridge uses the previous HTTP contract and Prisma model. Build separately.
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const baseline = "2ec5682aa65ccde821df40ceacd883c9e238feb3";
const root = fileURLToPath(new URL("../", import.meta.url));
const [name = "gestao-bridge-h02", ...extra] = process.argv.slice(2);
if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name) || extra.length) throw Error("Invalid worktree name");
const target = resolve(root, "../plug_worktrees/plug_server", name);
execFileSync("git", ["worktree", "add", "--detach", "--", target, baseline], {
  cwd: root,
  stdio: "inherit",
});
execFileSync(
  "git",
  ["apply", "--whitespace=error", join(root, "prisma", "management-bridge.patch")],
  { cwd: target, stdio: "inherit" },
);
process.stdout.write(target + "\n");
