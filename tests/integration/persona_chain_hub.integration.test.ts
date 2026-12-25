import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import request from "supertest";
import { expect, it } from "vitest";
import { z } from "zod";

const fixture = resolve("tests/fixtures/homologation/persona_chain_hub.cts");
const launcher = resolve("node_modules/tsx/dist/cli.mjs");
const engine = z.object({
  agentId: z.uuid(),
  agentAuthToken: z.string().min(1),
  agentRefreshToken: z.string().min(1),
});
const ready = z.object({
  hubUrl: z.string().regex(/^http:\/\/127\.0\.0\.1:\d+$/),
  persistence: z.literal("memory"),
  resumed: z.literal(false),
  client: z.object({ email: z.email(), password: z.string().min(1) }),
  engines: z.object({ postgres: engine, mssql: engine, sybase: engine }),
});

it("should start the MCP companion from a private session and expose three approved agents", async () => {
  const runId = `se7e_persona_${randomBytes(6).toString("hex")}_test`;
  const root = join(tmpdir(), runId);
  const sessionRoot = join(root, `chain-${randomBytes(16).toString("hex")}`);
  const manifest = join(sessionRoot, "manifest.json");
  const output = join(sessionRoot, "hub-ready.json");
  mkdirSync(root, { mode: 0o700 });
  try {
    mkdirSync(sessionRoot, { mode: 0o700 });
    const engines = { postgres: {}, mssql: {}, sybase: {} };
    writeFileSync(manifest, JSON.stringify({ runId, root, sessionRoot, engines }));
    const child = spawn(process.execPath, [launcher, fixture], {
      cwd: sessionRoot,
      stdio: "ignore",
      windowsHide: true,
      env: {
        SYSTEMROOT: process.env.SYSTEMROOT,
        TEMP: tmpdir(),
        TMPDIR: tmpdir(),
        TMP: tmpdir(),
        NODE_ENV: "test",
        CONTAINER_PERSISTENCE_MODE: "memory",
        CONTAINER_EMAIL_SENDER_MODE: "noop",
        PERSONA_CHAIN_MANIFEST: manifest,
        DATABASE_URL: "postgresql://127.0.0.1:1/unused_test",
        JWT_ACCESS_SECRET: randomUUID().repeat(2),
        JWT_REFRESH_SECRET: randomUUID().repeat(2),
      },
    });
    const closed = once(child, "close");
    try {
      const deadline = Date.now() + 60_000;
      while (!existsSync(output)) {
        if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) {
          throw new Error(`MCP companion failed to publish readiness: ${fixture}`);
        }
        await delay(50);
      }
      const hub = ready.parse(JSON.parse(readFileSync(output, "utf8")));
      const agents = Object.values(hub.engines);
      expect(new Set(agents.map((item) => item.agentId)).size).toBe(3);
      expect(new Set(agents.map((item) => item.agentAuthToken)).size).toBe(3);
      const login = await request(hub.hubUrl)
        .post("/api/v1/client-auth/login")
        .send(hub.client)
        .expect(200);
      const catalog = await request(hub.hubUrl)
        .get("/api/v1/client/me/agents")
        .set("Authorization", `Bearer ${login.body.accessToken as string}`)
        .expect(200);
      expect(catalog.body.agentIds).toHaveLength(3);
      expect(new Set(catalog.body.agentIds)).toEqual(new Set(agents.map((item) => item.agentId)));
    } finally {
      writeFileSync(join(sessionRoot, "hub-stop"), "");
      const timer = setTimeout(() => child.kill(), 5000);
      try {
        await closed;
      } finally {
        clearTimeout(timer);
      }
    }
    expect(child.exitCode).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 75_000);
