import path from "node:path";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";

import { gestaoI02HubOrigin, gestaoI02HubPort } from "./gestao_i02_ports";

export interface GestaoI02HubProcess {
  readonly origin: string;
  readonly port: number;
  close(): Promise<void>;
}

const rootDir = path.resolve(__dirname, "..", "..", "..");
const tsxCliPath = path.join(rootDir, "node_modules", "tsx", "dist", "cli.mjs");
const childScriptPath = path.join(
  rootDir,
  "tests",
  "integration",
  "helpers",
  "gestao_i02_child.ts",
);

const waitForProcessExit = (
  child: ChildProcessByStdio<null, Readable, Readable>,
  timeoutMs: number,
): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Tempo esgotado à espera da saída do hub I02 isolado."));
    }, timeoutMs);
    child.once("exit", () => {
      clearTimeout(timeout);
      resolve();
    });
  });

export const spawnGestaoI02HubProcess = async (): Promise<GestaoI02HubProcess> => {
  const port = gestaoI02HubPort();
  const child = spawn(process.execPath, [tsxCliPath, childScriptPath], {
    cwd: rootDir,
    env: {
      ...process.env,
      NODE_ENV: "test",
      CONTAINER_PERSISTENCE_MODE: "memory",
      CONTAINER_EMAIL_SENDER_MODE: "noop",
      GESTAO_I02_HUB_PORT: String(port),
      DATABASE_URL:
        process.env.DATABASE_URL?.trim() ||
        "postgres://i02:i02@127.0.0.1:5432/gestao_i02_hub_unused_test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdoutBuffer = "";
  let stderrBuffer = "";
  const origin = await new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(
        new Error(
          `Tempo esgotado à espera do hub I02 isolado.\nstdout:\n${stdoutBuffer}\nstderr:\n${stderrBuffer}`,
        ),
      );
    }, 25_000);
    const cleanup = (): void => {
      clearTimeout(timeout);
      child.stdout.off("data", onStdout);
      child.stderr.off("data", onStderr);
      child.off("exit", onExit);
    };
    const onStdout = (chunk: Buffer): void => {
      const text = chunk.toString("utf8");
      stdoutBuffer += text;
      const marker = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.startsWith("TEST_SERVER_READY "));
      if (!marker) {
        return;
      }
      cleanup();
      resolve(marker.slice("TEST_SERVER_READY ".length).trim());
    };
    const onStderr = (chunk: Buffer): void => {
      stderrBuffer += chunk.toString("utf8");
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      cleanup();
      reject(
        new Error(
          `Hub I02 isolado saiu no bootstrap (code=${code ?? "null"}, signal=${signal ?? "null"}).\nstdout:\n${stdoutBuffer}\nstderr:\n${stderrBuffer}`,
        ),
      );
    };
    child.stdout.on("data", onStdout);
    child.stderr.on("data", onStderr);
    child.once("exit", onExit);
  });

  return {
    origin: origin || gestaoI02HubOrigin(port),
    port,
    close: async () => {
      if (child.killed || child.exitCode !== null) {
        return;
      }
      child.kill("SIGTERM");
      await waitForProcessExit(child, 10_000);
    },
  };
};
