import { randomUUID } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";

import {
  assertCommandTransport,
  requiresLiveCommandCapability,
} from "../../src/application/agent_commands/command_transport_guard";
import {
  bridgeCommandSchema,
  bridgeSingleCommandSchema,
} from "../../src/shared/validators/agent_command";
import { captureActionIoExpectation } from "../../src/shared/validators/action_io_response_expectation";
import { isValidActionIoResponse } from "../../src/shared/validators/action_io_result";
import { isAckRetryEligibleCommand } from "../../src/presentation/socket/hub/relay/rpc_bridge_command_helpers";
import { createApp } from "../../src/app";
import { assertActionIoTransport } from "../../src/application/agent_commands/action_io_transport_guard";
import { env } from "../../src/shared/config/env";
import { buildHubServerCapabilities } from "../../src/shared/constants/agent_transport_contract";
import { getTestRepositoryAccess } from "../../src/shared/di/container";
import { registerOwnerAndClientSession } from "./helpers/client_sessions";
import { seedAgent, seedAgentBinding } from "./helpers/seed_agent";

const app = createApp();
const repositories = getTestRepositoryAccess();

const actionMethods = [
  "agent.action.run",
  "agent.action.validateRun",
  "agent.action.cancel",
  "agent.action.getExecution",
  "agent.action.sendInput",
  "agent.action.closeInput",
  "agent.action.getInputStatus",
  "agent.action.readIo",
  "agent.action.listAvailable",
  "agent.action.findExecution",
] as const;

describe("F07 hub actions H066 R003–R012 (V09 / V16 / V19)", () => {
  const hash = "a".repeat(64);
  const guarded = (
    method: string,
  ): { method: string; id: string; params: Record<string, string> } => ({
    id: "request-guarded",
    method,
    params: { action_id: "restart", idempotency_key: "key", expected_definition_hash: hash },
  });
  it.each(["agent.action.run", "agent.action.validateRun"])(
    "requires %s live hash negotiation, individual request and no retries",
    (method) => {
      const raw = guarded(method);
      const item = bridgeSingleCommandSchema.parse(raw);
      expect(buildHubServerCapabilities().extensions.actionDefinitionGuard).toBe(1);
      expect(isAckRetryEligibleCommand(item)).toBe(false);
      expect(requiresLiveCommandCapability(item)).toBe(true);
      for (const value of [null, undefined, true, "1", 2]) {
        expect(() =>
          assertCommandTransport(item, { extensions: { actionDefinitionGuard: value } }),
        ).toThrow();
      }
      expect(() =>
        assertCommandTransport(item, { extensions: { actionDefinitionGuard: 1 } }),
      ).not.toThrow();
      for (const id of [null, undefined, " "])
        expect(bridgeCommandSchema.safeParse({ ...raw, id }).success).toBe(false);
      expect(bridgeCommandSchema.safeParse([raw]).success).toBe(false);
      expect(
        bridgeCommandSchema.safeParse({
          ...raw,
          params: { ...raw.params, io: { version: 1, mode: "faithful", close_input: true } },
        }).success,
      ).toBe(false);
      for (const value of ["", hash.toUpperCase(), hash.slice(1), "sha256:" + hash])
        expect(
          bridgeCommandSchema.safeParse({
            ...raw,
            params: { ...raw.params, expected_definition_hash: value },
          }).success,
        ).toBe(false);
    },
  );
  it("binds protected previews to the exact hash, version and action without requiring I/O", () => {
    const raw = guarded("agent.action.validateRun");
    const expected = captureActionIoExpectation(raw);
    const result = {
      valid: true,
      action_id: "restart",
      action_type: "commandLine",
      definition_guard_version: 1,
      definition_snapshot_hash: "sha256:" + hash,
      would_replay_existing_execution: false,
    };
    const accepts = (patch: Record<string, unknown>): boolean =>
      isValidActionIoResponse(raw.method, { result: { ...result, ...patch } }, expected);
    expect(accepts({})).toBe(true);
    for (const patch of [
      { action_id: "other" },
      { definition_guard_version: undefined },
      { definition_guard_version: 2 },
      { definition_snapshot_hash: hash },
      { definition_snapshot_hash: "sha256:" + "b".repeat(64) },
    ])
      expect(accepts(patch)).toBe(false);
    expect(isValidActionIoResponse(raw.method, { error: { code: -32000 } }, expected)).toBe(true);
  });
  it("keeps ENABLE_ACTION_IO_HOMOLOGATION off and does not advertise agentActions", () => {
    expect(env.enableActionIoHomologation).toBe(false);
    expect(buildHubServerCapabilities().extensions).not.toHaveProperty("agentActions");
    expect(env.nodeEnv === "production" ? env.enableActionIoHomologation : false).toBe(false);
    expect(() =>
      assertActionIoTransport(
        {
          method: "agent.action.readIo",
          params: { execution_id: "e", after_sequence: 0, max_bytes: 65536, wait_ms: 0 },
        },
        {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
          limits: {
            max_payload_bytes: 524288,
            max_decoded_payload_bytes: 524288,
            max_compressed_payload_bytes: 524288,
          },
          extensions: { binaryPayload: true, transportFrame: "payload-frame/1.0" },
        },
      ),
    ).toThrow();
  });

  it("requires auth and returns hub 503 when the socket bridge is absent for each F07 method", async () => {
    const unauth = await request(app)
      .post("/api/v1/agents/commands")
      .send({
        agentId: randomUUID(),
        command: {
          jsonrpc: "2.0",
          id: "r",
          method: "agent.action.run",
          params: { action_id: "published-restart", idempotency_key: "k1" },
        },
      });
    expect(unauth.status).toBe(401);

    const session = await registerOwnerAndClientSession(app);
    const agent = await seedAgent({
      name: "F07 offline actions",
      cnpjCpf: `f07-actions-${Date.now()}`,
    });
    await seedAgentBinding(session.owner.userId, agent.agentId);
    await repositories.clientAgentAccess.addAccess(session.client.clientId, agent.agentId);

    const paramsFor = (method: (typeof actionMethods)[number]): Record<string, unknown> => {
      if (method === "agent.action.run" || method === "agent.action.validateRun") {
        return { action_id: "published-restart", idempotency_key: "k1" };
      }
      if (method === "agent.action.cancel" || method === "agent.action.getExecution") {
        return { execution_id: randomUUID() };
      }
      if (method === "agent.action.sendInput") {
        return {
          execution_id: randomUUID(),
          message_id: "m1",
          sequence: 0,
          data_base64: "QQ==",
        };
      }
      if (method === "agent.action.closeInput") {
        return { execution_id: randomUUID(), message_id: "m1", sequence: 0 };
      }
      if (method === "agent.action.getInputStatus") {
        return { execution_id: randomUUID(), message_id: "m1" };
      }
      if (method === "agent.action.readIo") {
        return { execution_id: randomUUID(), after_sequence: 0, max_bytes: 65536, wait_ms: 0 };
      }
      if (method === "agent.action.findExecution") {
        return { action_id: "published-restart", idempotency_key: "k1" };
      }
      return {};
    };

    for (const method of actionMethods) {
      const response = await request(app)
        .post("/api/v1/agents/commands")
        .set("Authorization", `Bearer ${session.client.accessToken}`)
        .send({
          agentId: agent.agentId,
          command: { jsonrpc: "2.0", id: method, method, params: paramsFor(method) },
        });
      // Isolated createApp has no socket bridge. This 503 is hub unavailability,
      // distinct from a live agent JSON-RPC envelope. F07 does not assume F04 socket.
      expect(response.status).toBe(503);
      expect(response.body.code).toBe("SERVICE_UNAVAILABLE");
    }
  });

  it("two authenticated callers both get 503 and do not receive a shared execution", async () => {
    const first = await registerOwnerAndClientSession(app);
    const second = await registerOwnerAndClientSession(app);
    const agent = await seedAgent({
      name: "F07 two consumers",
      cnpjCpf: `f07-two-${Date.now()}`,
    });
    await seedAgentBinding(first.owner.userId, agent.agentId);
    await repositories.clientAgentAccess.addAccess(first.client.clientId, agent.agentId);
    await repositories.clientAgentAccess.addAccess(second.client.clientId, agent.agentId);

    const command = {
      agentId: agent.agentId,
      command: {
        jsonrpc: "2.0",
        id: "run",
        method: "agent.action.run",
        params: { action_id: "published-restart", idempotency_key: "same-client" },
      },
    };
    const a = await request(app)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${first.client.accessToken}`)
      .send(command);
    const b = await request(app)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${second.client.accessToken}`)
      .send(command);
    expect(a.status).toBe(503);
    expect(b.status).toBe(503);
    expect(a.body.execution_id).toBeUndefined();
    expect(b.body.execution_id).toBeUndefined();
  });

  it("does not mount /management/*", async () => {
    const missing = await request(app).get("/api/v1/management/agents");
    expect(missing.status).toBeGreaterThanOrEqual(400);
  });

  it("GET is not an action command surface", async () => {
    const getCommands = await request(app).get("/api/v1/agents/commands");
    expect(getCommands.status).toBeGreaterThanOrEqual(400);
  });

  it.skip("V19 live agent socket returning HTTP 200 + JSON-RPC (no agent fixture; skip ≠ pass)", () => {
    expect(process.env.GESTAO_F07_LIVE_AGENT).toBe("1");
    expect.fail("live agent socket is not available in this worktree");
  });

  it.skip("V19 ENABLE_ACTION_IO_HOMOLOGATION live path (flag stays off; skip ≠ pass)", () => {
    expect(process.env.ENABLE_ACTION_IO_HOMOLOGATION).toBe("true");
    expect.fail("I/O homologation must stay off in test-server and production");
  });

  it.skip("H066 closed with all RPC lines (I03 only; skip ≠ pass)", () => {
    expect(process.env.GESTAO_I03_H066).toBe("1");
    expect.fail("H066 closes only in I03");
  });
});
