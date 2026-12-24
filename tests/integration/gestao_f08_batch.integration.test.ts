import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import request from "supertest";
import { io, type Socket } from "socket.io-client";
import { expect, it } from "vitest";

import { SQL_OPERATION_TRANSPORT } from "../../src/shared/constants/sql_operation_transport";
import { env } from "../../src/shared/config/env";
import { getTestRepositoryAccess } from "../../src/shared/di/container";
import { decodePayloadFrame, encodePayloadFrame } from "../../src/shared/utils/payload_frame";
import { createTestServer } from "../helpers/test_server";
import { registerOwnerAndClientSession } from "./helpers/client_sessions";
import { seedAgent, seedAgentBinding } from "./helpers/seed_agent";

const once = (socket: Socket, event: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const ready = (): void => {
      clearTimeout(timeout);
      resolve();
    };
    const timeout = setTimeout(() => {
      socket.off(event, ready);
      reject(new Error("Missing " + event));
    }, 5000);
    socket.once(event, ready);
  });

const expectedSource = { version: 1, dialect: "postgres", identityHash: "a".repeat(64) };
const expectedStructure = {
  version: 1,
  resources: [
    {
      resource: { schema: "public", name: "fixture", type: "table" },
      columns: [{ name: "id", nativeType: "int4", nullable: false, size: 32, scale: 0 }],
      constraints: { primaryKeys: [], uniqueKeys: [], foreignKeys: [] },
    },
  ],
};

const query = (
  value: number,
): { id: string; jsonrpc: string; method: string; params: Record<string, unknown> } => ({
  jsonrpc: "2.0",
  id: randomUUID(),
  method: "sql.execute",
  params: {
    database: "fixture",
    sql: "SELECT id FROM fixture WHERE id = :id",
    params: { id: value },
    client_token: "fixture-only",
    expectedSource,
    expectedStructure,
    options: { timeout_ms: 1500, max_rows: 4 },
  },
});

it.each([
  "enabled",
  "sourceIdentity",
  "sourceSchema",
  "sourceConstraints",
  "batchSupport",
] as const)(
  "F08 checks %s on a live agent session before forwarding a verified native batch",
  async (missing) => {
    const extensions: Record<string, unknown> = {
      sourceIdentity: 1,
      sourceSchema: 1,
      sourceConstraints: 1,
      batchSupport: true,
      sqlOperations: SQL_OPERATION_TRANSPORT,
      actionDefinitionGuard: 1,
    };
    if (missing !== "enabled") delete extensions[missing];
    const server = await createTestServer();
    const url = server.getUrl();
    let socket: Socket | undefined;
    try {
      const { owner, client } = await registerOwnerAndClientSession(url);
      const { agentId } = await seedAgent({ name: "F08", cnpjCpf: "fixture-" + randomUUID() });
      await seedAgentBinding(owner.userId, agentId);
      const auth = await request(url)
        .post("/api/v1/auth/agent-login")
        .send({ email: owner.email, password: owner.password, agentId })
        .expect(200);
      socket = io(url + "/agents", {
        auth: { token: auth.body.accessToken },
        transports: ["websocket"],
        reconnection: false,
      });
      await once(socket, "connection:ready");
      const handshake = once(socket, "agent:capabilities");
      socket.emit(
        "agent:register",
        encodePayloadFrame({
          agentId,
          capabilities: {
            protocols: ["jsonrpc-v2"],
            encodings: ["json"],
            compressions: ["none"],
            extensions,
            limits: { max_batch_size: 2, max_rows: 3 },
          },
        }),
      );
      await handshake;
      if (env.socketAgentProtocolReadyGraceMs > 0) await delay(env.socketAgentProtocolReadyGraceMs);
      const first = query(1),
        second = query(2);
      const cmd = [first, second];
      const makeResult = (id: string, value: number): Record<string, unknown> => ({
        jsonrpc: "2.0",
        id,
        result: {
          execution_id: randomUUID(),
          rows: [{ id: value }],
          row_count: 1,
          truncated: false,
        },
      });
      // Wire order is not a publication or result identity.
      const responses = [makeResult(second.id, 2), makeResult(first.id, 1)];
      let reply: unknown = responses;
      const forwarded: unknown[] = [];
      socket.on("rpc:request", (frame: unknown) => {
        const decoded = decodePayloadFrame(frame);
        if (decoded.ok) forwarded.push(decoded.value.data);
        socket?.emit("rpc:response", encodePayloadFrame(reply));
      });
      const post = (command: unknown): request.Test =>
        request(url)
          .post("/api/v1/agents/commands")
          .set("Authorization", "Bearer " + client.accessToken)
          .send({ agentId, command, timeoutMs: 3000 });
      await post(cmd).expect(403);
      await getTestRepositoryAccess().clientAgentAccess.addAccess(client.clientId, agentId);
      if (missing !== "enabled") {
        const refused = await post(cmd).expect(409);
        expect(refused.body).toMatchObject({
          code: "CAPABILITY_UNAVAILABLE",
          details: { effects_possible: false, retryable: false, reason: "not_advertised" },
        });
        expect(forwarded).toEqual([]);
        return;
      }
      await post([first, first]).expect(400);
      await post([first, second, query(3)]).expect(400);
      await post({
        id: randomUUID(),
        method: "sql.executeBatch",
        params: { database: "fixture", expectedSource, commands: [{ sql: "SELECT 1" }] },
      }).expect(400);
      await post({
        id: randomUUID(),
        method: "sql.bulkInsert",
        params: {
          table: "fixture",
          database: "fixture",
          expectedSource,
          columns: [{ name: "id", type: "i32" }],
          rows: [[1]],
        },
      }).expect(400);
      expect(forwarded).toEqual([]);
      const response = await post(cmd).expect(200);
      expect(forwarded).toHaveLength(1);
      expect(forwarded[0]).toMatchObject(
        cmd.map((item) => ({
          ...item,
          params: { ...item.params, options: { timeout_ms: 1500, max_rows: 3 } },
        })),
      );
      expect(response.body).toMatchObject({
        mode: "bridge",
        agentId,
        requestId: expect.any(String),
        response: { type: "batch", success: true },
      });
      const items: unknown = response.body.response.items;
      expect(items).toHaveLength(2);
      expect(items).toEqual(
        expect.arrayContaining(responses.map(({ id, result }) => ({ id, success: true, result }))),
      );
      const hash = "f".repeat(64);
      for (const method of ["sql.bulkInsert", "sql.executeBatch"]) {
        const id = randomUUID();
        const reference = { operationId: randomUUID(), fingerprint: hash };
        const write = {
          id,
          method,
          params: {
            ...reference,
            contractVersion: 1,
            protectedOperation: 1,
            sourcePhysicalId: "b".repeat(64),
            database: "fixture",
            client_token: "fixture-only",
            expectedSource,
            expectedStructure,
            timeoutMs: 1000,
            maxAffectedRows: 1,
            steps: [
              {
                id: "create",
                effect: "insert",
                sql: "INSERT INTO fixture(id) VALUES (1)",
                params: {},
                outputs: {},
                affectedRows: { min: 1, max: 1 },
              },
            ],
          },
        };
        reply = {
          jsonrpc: "2.0",
          id,
          result: {
            ...reference,
            state: "resultado_desconhecido",
            executionId: randomUUID(),
            directlyAffectedRows: null,
          },
        };
        await post([write]).expect(400);
        await post(write).expect(200);
        expect(forwarded.at(-1)).toMatchObject(write);
      }
      const preview = {
        id: randomUUID(),
        method: "agent.action.validateRun",
        params: {
          action_id: "fixture",
          idempotency_key: randomUUID(),
          expected_definition_hash: hash,
          client_token: "fixture-only",
        },
      };
      reply = {
        jsonrpc: "2.0",
        id: preview.id,
        result: {
          valid: true,
          action_id: "fixture",
          action_type: "commandLine",
          definition_guard_version: 1,
          definition_snapshot_hash: "sha256:" + hash,
          would_replay_existing_execution: false,
        },
      };
      await post(preview).expect(200);
      expect(forwarded.at(-1)).toMatchObject(preview);
      expect(forwarded).toHaveLength(4);
    } finally {
      socket?.disconnect();
      await server.close();
    }
  },
);
