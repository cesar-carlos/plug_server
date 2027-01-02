import { randomBytes, randomUUID } from "node:crypto";
import request from "supertest";
import { io as ioClient } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createTestServer } from "../helpers/test_server";
import * as socketAudit from "../../src/application/services/socket_audit.service";
import { approveClientRegistrationByToken } from "./helpers/approve_client_registration";
import { approveRegistrationByToken } from "./helpers/approve_registration";
import { seedAgent, seedAgentBinding } from "./helpers/seed_agent";
import { nextValidTestCnpj } from "./helpers/valid_test_cnpj";
import {
  decodePayloadFrame,
  encodePayloadFrame,
  isPayloadFrameEnvelope,
} from "../../src/shared/utils/payload_frame";
import { isRecord, toRequestId } from "../../src/shared/utils/rpc_types";
import { env } from "../../src/shared/config/env";
import { overrideEnv } from "../helpers/override_env";
import { agentProfileReliabilityMetrics } from "../../src/application/services/agent_profile_reliability_metrics.service";
import { container, getTestRepositoryAccess } from "../../src/shared/di/container";
import { hasRestPendingCorrelationId } from "../../src/presentation/socket/hub/registries/rest_pending_requests";
import { decodeAgentsStreamPullWirePayload } from "../../src/presentation/socket/consumers/agents_stream_pull_wire";
import { agentsNamespace } from "../../src/socket";
import { Client } from "../../src/domain/entities/client.entity";
import { User } from "../../src/domain/entities/user.entity";

let testAgentId: string;
const repositories = getTestRepositoryAccess();
const makeLargeText = (length: number): string => {
  const alphabet =
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_!@#$%^&*()+=[]{}";
  let output = "";
  for (let index = 0; index < length; index += 1) {
    output += alphabet[(index * 17) % alphabet.length];
  }
  return output;
};

const connectConsumer = (
  baseUrl: string,
  token: string,
  timeoutMs = 10_000,
): Promise<ReturnType<typeof ioClient>> =>
  new Promise<ReturnType<typeof ioClient>>((resolve, reject) => {
    const socket = ioClient(`${baseUrl}/consumers`, {
      auth: { token },
      transports: ["websocket"],
    });
    const timeout = setTimeout(() => {
      socket.disconnect();
      reject(new Error(`Timed out waiting for connection:ready on /consumers (${timeoutMs}ms)`));
    }, timeoutMs);
    socket.on("connection:ready", (rawPayload: unknown) => {
      clearTimeout(timeout);
      const decoded = decodePayloadFrame(rawPayload);
      if (!decoded.ok) {
        reject(new Error(`Failed to decode connection:ready: ${decoded.error.message}`));
        return;
      }
      resolve(socket);
    });
    socket.on("connect_error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });

const connectAgent = (
  baseUrl: string,
  token: string,
  timeoutMs = 10_000,
): Promise<ReturnType<typeof ioClient>> =>
  new Promise<ReturnType<typeof ioClient>>((resolve, reject) => {
    const socket = ioClient(`${baseUrl}/agents`, {
      auth: { token },
      transports: ["websocket"],
    });
    const timeout = setTimeout(() => {
      socket.disconnect();
      reject(new Error(`Timed out waiting for connection:ready on /agents (${timeoutMs}ms)`));
    }, timeoutMs);
    socket.on("connection:ready", (rawPayload: unknown) => {
      clearTimeout(timeout);
      const decoded = decodePayloadFrame(rawPayload);
      if (!decoded.ok) {
        reject(new Error(`Failed to decode connection:ready: ${decoded.error.message}`));
        return;
      }
      resolve(socket);
    });
    socket.on("connect_error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });

const waitForEvent = <T>(
  socket: ReturnType<typeof ioClient>,
  eventName: string,
  timeoutMs = 5_000,
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(eventName, onEvent);
      reject(new Error(`Timed out waiting for ${eventName}`));
    }, timeoutMs);

    const onEvent = (payload: T): void => {
      clearTimeout(timeout);
      socket.off(eventName, onEvent);
      resolve(payload);
    };

    socket.on(eventName, onEvent);
  });

const decodeAgentsCommandWirePayload = <T>(rawPayload: unknown): T => {
  if (isPayloadFrameEnvelope(rawPayload)) {
    const decoded = decodePayloadFrame(rawPayload);
    if (!decoded.ok) {
      throw new Error(`Failed to decode agents command wire payload: ${decoded.error.message}`);
    }
    if (!isRecord(decoded.value.data)) {
      throw new Error("agents command wire payload body must be an object");
    }
    return decoded.value.data as T;
  }
  if (isRecord(rawPayload)) {
    return rawPayload as T;
  }
  throw new Error("agents command wire payload must be an object or PayloadFrame");
};

const waitForAgentsCommandResponse = <T>(
  socket: ReturnType<typeof ioClient>,
  timeoutMs = 5_000,
): Promise<T> =>
  waitForEvent<unknown>(socket, "agents:command_response", timeoutMs).then(
    decodeAgentsCommandWirePayload<T>,
  );

const waitForAgentsStreamPullResponse = <T>(
  socket: ReturnType<typeof ioClient>,
  timeoutMs = 5_000,
): Promise<T> =>
  waitForEvent<unknown>(socket, "agents:stream_pull_response", timeoutMs).then(
    decodeAgentsStreamPullWirePayload<T>,
  );

const registerAgentAndWaitReady = async (
  socket: ReturnType<typeof ioClient>,
  capabilities: Record<string, unknown>,
  agentId = testAgentId,
): Promise<void> => {
  const capabilitiesPromise = waitForEvent<unknown>(socket, "agent:capabilities");
  socket.emit(
    "agent:register",
    encodePayloadFrame({
      agentId,
      capabilities,
      timestamp: new Date().toISOString(),
    }),
  );
  await capabilitiesPromise;
  if (env.socketAgentProtocolReadyGraceMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, env.socketAgentProtocolReadyGraceMs));
  }
};

const createAdminAccessToken = async (baseUrl: string): Promise<string> => {
  const unique = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const email = `socket-admin-${unique}@test.com`;
  const password = "SocketAdmin1";
  const registerRes = await request(baseUrl)
    .post("/api/v1/auth/register")
    .send({ email, password });
  expect(registerRes.status).toBe(201);
  await approveRegistrationByToken(baseUrl, registerRes.body.approvalToken as string);
  const userId = registerRes.body.user.id as string;
  const currentUser = await repositories.user.findById(userId);
  expect(currentUser).not.toBeNull();
  await repositories.user.save(
    User.create({
      id: userId,
      email,
      passwordHash: currentUser!.passwordHash,
      role: "admin",
      status: "active",
      createdAt: currentUser!.createdAt,
      ...(currentUser!.celular !== undefined ? { celular: currentUser!.celular } : {}),
    }),
  );
  const loginRes = await request(baseUrl).post("/api/v1/auth/login").send({
    email,
    password,
  });
  expect(loginRes.status).toBe(200);
  return loginRes.body.accessToken as string;
};

const createUserAccessToken = async (
  baseUrl: string,
): Promise<{ userId: string; accessToken: string }> => {
  const unique = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const email = `socket-user-${unique}@test.com`;
  const password = "SocketUser1";
  const registerRes = await request(baseUrl)
    .post("/api/v1/auth/register")
    .send({ email, password });
  expect(registerRes.status).toBe(201);
  await approveRegistrationByToken(baseUrl, registerRes.body.approvalToken as string);

  const loginRes = await request(baseUrl).post("/api/v1/auth/login").send({
    email,
    password,
  });
  expect(loginRes.status).toBe(200);

  return {
    userId: registerRes.body.user.id as string,
    accessToken: loginRes.body.accessToken as string,
  };
};

const createClientAccessToken = async (
  baseUrl: string,
  ownerEmail: string,
): Promise<{ clientId: string; accessToken: string }> => {
  const unique = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const registerResponse = await request(baseUrl)
    .post("/api/v1/client-auth/register")
    .send({
      ownerEmail,
      email: `socket-client-${unique}@test.com`,
      password: "SocketClient1",
      name: "Socket",
      lastName: "Client",
    });
  expect(registerResponse.status).toBe(201);
  await approveClientRegistrationByToken(baseUrl, registerResponse.body.approvalToken as string);
  const loginResponse = await request(baseUrl)
    .post("/api/v1/client-auth/login")
    .send({
      email: `socket-client-${unique}@test.com`,
      password: "SocketClient1",
    });
  expect(loginResponse.status).toBe(200);

  return {
    clientId: registerResponse.body.client.id as string,
    accessToken: loginResponse.body.accessToken as string,
  };
};

const setUserStatus = async (userId: string, status: "active" | "blocked"): Promise<void> => {
  const currentUser = await repositories.user.findById(userId);
  expect(currentUser).not.toBeNull();
  await repositories.user.save(
    User.create({
      id: userId,
      email: currentUser!.email,
      passwordHash: currentUser!.passwordHash,
      role: currentUser!.role,
      status,
      createdAt: currentUser!.createdAt,
      ...(currentUser!.celular !== undefined ? { celular: currentUser!.celular } : {}),
    }),
  );
  if (status === "blocked") {
    container.authService.invalidateSnapshotCache(userId);
  }
};

const setClientStatus = async (clientId: string, status: "active" | "blocked"): Promise<void> => {
  const currentClient = await repositories.client.findById(clientId);
  expect(currentClient).not.toBeNull();
  await repositories.client.save(
    new Client({
      id: currentClient!.id,
      userId: currentClient!.userId,
      email: currentClient!.email,
      passwordHash: currentClient!.passwordHash,
      name: currentClient!.name,
      lastName: currentClient!.lastName,
      ...(currentClient!.mobile !== undefined ? { mobile: currentClient!.mobile } : {}),
      ...(currentClient!.thumbnailUrl !== undefined
        ? { thumbnailUrl: currentClient!.thumbnailUrl }
        : {}),
      credentialsUpdatedAt: currentClient!.credentialsUpdatedAt,
      status,
      createdAt: currentClient!.createdAt,
      updatedAt: new Date(),
    }),
  );
  if (status === "blocked") {
    container.clientAuthService.invalidateSnapshotCache(clientId);
  }
};

describe("Socket namespaces", () => {
  let server: Awaited<ReturnType<typeof createTestServer>>;
  let baseUrl: string;
  let accessToken: string;
  let ownerUserId: string;
  let ownerEmail: string;
  let clientAccessToken: string;
  let clientId: string;
  let agentAccessToken: string;

  beforeAll(async () => {
    server = await createTestServer();
    baseUrl = server.getUrl();

    const suiteRunId = randomBytes(6).toString("hex");
    ownerEmail = `socket-${suiteRunId}@test.com`;
    const clientEmail = `socket-client-${suiteRunId}@test.com`;
    testAgentId = randomUUID();

    const registerRes = await request(baseUrl)
      .post("/api/v1/auth/register")
      .send({ email: ownerEmail, password: "SocketTest1" });

    expect(registerRes.status).toBe(201);
    await approveRegistrationByToken(baseUrl, registerRes.body.approvalToken as string);

    const userLoginRes = await request(baseUrl).post("/api/v1/auth/login").send({
      email: ownerEmail,
      password: "SocketTest1",
    });
    expect(userLoginRes.status).toBe(200);
    accessToken = userLoginRes.body.accessToken as string;

    const userId: string = registerRes.body.user.id as string;
    ownerUserId = userId;
    await seedAgent({
      agentId: testAgentId,
      name: "Socket Test Agent",
      cnpjCpf: `socket-test-${userId.slice(0, 8)}`,
    });
    await seedAgentBinding(userId, testAgentId);

    const clientRegisterRes = await request(baseUrl).post("/api/v1/client-auth/register").send({
      ownerEmail,
      email: clientEmail,
      password: "SocketClient1",
      name: "Socket",
      lastName: "Client",
    });
    expect(clientRegisterRes.status).toBe(201);
    await approveClientRegistrationByToken(baseUrl, clientRegisterRes.body.approvalToken as string);
    const clientLoginRes = await request(baseUrl).post("/api/v1/client-auth/login").send({
      email: clientEmail,
      password: "SocketClient1",
    });
    expect(clientLoginRes.status).toBe(200);
    clientId = clientRegisterRes.body.client.id as string;
    clientAccessToken = clientLoginRes.body.accessToken as string;

    const agentLoginRes = await request(baseUrl).post("/api/v1/auth/agent-login").send({
      email: ownerEmail,
      password: "SocketTest1",
      agentId: testAgentId,
    });

    expect(agentLoginRes.status).toBe(200);
    agentAccessToken = agentLoginRes.body.accessToken as string;
  });

  afterAll(async () => {
    await server.close();
  });

  describe("/consumers namespace", () => {
    it("should audit authenticated REST and agents:command validation refusals once without secrets", async () => {
      const token = await createAdminAccessToken(baseUrl);
      const consumer = await connectConsumer(baseUrl, token);
      const audit = vi.spyOn(socketAudit, "recordSocketAuditEvent").mockResolvedValue(undefined);
      try {
        const command = {
          jsonrpc: "2.0",
          id: randomUUID(),
          method: "sql.describeQuery",
          params: {
            contractVersion: 1,
            database: "sensitive",
            sql: "SELECT private_value FROM fixture",
          },
        };
        const http = await request(baseUrl)
          .post("/api/v1/agents/commands")
          .set("Authorization", "Bearer " + token)
          .send({ agentId: testAgentId, command })
          .expect(400);
        const id = randomUUID();
        const reply = waitForAgentsCommandResponse<unknown>(consumer);
        consumer.emit("agents:command", { agentId: testAgentId, command: { ...command, id } });
        expect(await reply).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
        const rows = audit.mock.calls.map(([event]) => event);
        expect(rows).toEqual([
          expect.objectContaining({
            eventType: "rest:command.invalid",
            requestId: command.id,
            traceId: http.headers["x-request-id"],
          }),
          expect.objectContaining({ eventType: "agents:command.invalid", requestId: id }),
        ]);
        expect(JSON.stringify(rows)).not.toMatch(/sensitive|private_value|Bearer/);
      } finally {
        audit.mockRestore();
        consumer.disconnect();
      }
    });
    it("should audit hub-assigned IDs and RPC errors once on both direct channels", async () => {
      const token = await createAdminAccessToken(baseUrl);
      const consumer = await connectConsumer(baseUrl, token);
      const agent = await connectAgent(baseUrl, agentAccessToken);
      const audit = vi.spyOn(socketAudit, "recordSocketAuditEvent").mockResolvedValue(undefined);
      const ids: unknown[] = [];
      agent.on("rpc:request", (wire: unknown) => {
        const cmd = decodeAgentsCommandWirePayload<Record<string, unknown>>(wire);
        if (cmd.method !== "agent.getHealth") return;
        ids.push(cmd.id);
        agent.emit(
          "rpc:response",
          encodePayloadFrame({
            jsonrpc: "2.0",
            id: cmd.id,
            error: { code: -32000, message: "private-message" },
          }),
        );
      });
      try {
        await registerAgentAndWaitReady(agent, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        });
        const body = {
          agentId: testAgentId,
          command: { method: "agent.getHealth", jsonrpc: "2.0", params: {} },
        };
        const http = await request(baseUrl)
          .post("/api/v1/agents/commands")
          .set("Authorization", "Bearer " + token)
          .send(body)
          .expect(200);
        const reply = waitForAgentsCommandResponse<unknown>(consumer);
        consumer.emit("agents:command", body);
        const socket = await reply;
        expect(ids).toHaveLength(2);
        expect(new Set(ids).size).toBe(2);
        expect(http.body.requestId).toEqual(ids[0]);
        expect(socket).toMatchObject({ requestId: ids[1] });
        const rows = audit.mock.calls.map(([event]) => event);
        expect(rows).toEqual(
          ["rest", "agents"].map((channel, i) =>
            expect.objectContaining({
              eventType: channel + ":command.rpc_error",
              requestId: ids[i],
              payload: { method: "agent.getHealth", rpcCode: -32000 },
            }),
          ),
        );
        expect(JSON.stringify(rows)).not.toContain("private-message");
      } finally {
        audit.mockRestore();
        consumer.disconnect();
        agent.disconnect();
      }
    });
    it.each([false, true])(
      "negotiates protected reads and metadata over HTTP, agents:command and relay without replay (paged=%s)",
      async (paged) => {
        const token = await createAdminAccessToken(baseUrl);
        const consumer = await connectConsumer(baseUrl, token);
        const agent = await connectAgent(baseUrl, agentAccessToken);
        const received: Record<string, unknown>[] = [];
        const column_metadata = [
          {
            name: "id",
            ordinal: 1,
            native_type: paged ? "decimal" : "int",
            size: paged ? 16 : 4,
            nullable: false,
            precision: paged ? 19 : 10,
            scale: paged ? 4 : 0,
          },
        ];
        agent.on("rpc:request", (wire: unknown) => {
          const cmd = decodeAgentsCommandWirePayload<Record<string, unknown>>(wire);
          if (cmd.method !== "sql.execute" && cmd.method !== "sql.describeQuery") return;
          received.push(cmd);
          const result =
            cmd.method === "sql.execute"
              ? {
                  rows: [{ id: paged ? "123456789012345.4567" : 1 }],
                  row_count: 1,
                  truncated: false,
                  column_metadata,
                  ...(paged && {
                    pagination: {
                      page: 1,
                      page_size: 1,
                      returned_rows: 1,
                      has_previous_page: false,
                      has_next_page: true,
                      next_cursor: "next-page",
                    },
                  }),
                }
              : { contractVersion: 1, column_metadata };
          agent.emit("rpc:response", encodePayloadFrame({ jsonrpc: "2.0", id: cmd.id, result }));
        });
        try {
          await registerAgentAndWaitReady(agent, {
            protocols: ["jsonrpc-v2"],
            encodings: ["json"],
            compressions: ["none"],
            extensions: {
              sqlReadOnly: 1,
              sqlDescribeQuery: 1,
              ...(paged && { sqlGuardedPagination: 1, sourceIdentity: 1 }),
            },
          });
          const started = waitForEvent<{ conversationId: string }>(
            consumer,
            "relay:conversation.started",
          );
          consumer.emit("relay:conversation.start", { agentId: testAgentId });
          const { conversationId } = await started;
          for (const method of ["sql.describeQuery", "sql.execute"]) {
            const params = {
              database: "fixture",
              client_token: "fixture-only",
              sql: paged
                ? "SELECT id FROM fixture WHERE empresa=:empresa AND filial=:filial ORDER BY id"
                : "SELECT id FROM fixture",
              ...(paged && {
                params: { empresa: 1, filial: 3 },
                expectedSource: { version: 1, dialect: "sybase", identityHash: "a".repeat(64) },
              }),
              ...(method === "sql.execute"
                ? { options: { read_only: true, ...(paged && { page: 1, page_size: 1 }) } }
                : { contractVersion: 1 }),
            };
            const makeCommand = (): Record<string, unknown> => ({
              jsonrpc: "2.0",
              method,
              id: randomUUID(),
              params,
            });
            const http = await request(baseUrl)
              .post("/api/v1/agents/commands")
              .set("Authorization", "Bearer " + token)
              .send({ agentId: testAgentId, command: makeCommand() })
              .expect(200);
            const socket = waitForAgentsCommandResponse<unknown>(consumer);
            consumer.emit("agents:command", { agentId: testAgentId, command: makeCommand() });
            const socketResult = await socket;
            const relayed = waitForEvent<unknown>(consumer, "relay:rpc.response");
            consumer.emit("relay:rpc.request", {
              conversationId,
              frame: encodePayloadFrame(makeCommand()),
            });
            const relayResult = decodeAgentsCommandWirePayload<unknown>(await relayed);
            for (const response of [http.body, socketResult, relayResult]) {
              expect(JSON.stringify(response)).toContain(JSON.stringify(column_metadata));
              expect(JSON.stringify(response)).not.toContain("fixture-only");
              if (paged && method === "sql.execute") {
                expect(JSON.stringify(response)).toContain("123456789012345.4567");
                expect(JSON.stringify(response)).toContain("next-page");
              }
            }
            const forwarded = received.filter((c) => c.method === method);
            expect(forwarded).toHaveLength(3);
            for (const c of forwarded) expect(c.params).toEqual(params);
          }
        } finally {
          consumer.disconnect();
          agent.disconnect();
        }
      },
    );
    it("preserves explicit insert and legacy absence independently from update on both command channels", async () => {
      const token = await createAdminAccessToken(baseUrl);
      const consumer = await connectConsumer(baseUrl, token);
      const agent = await connectAgent(baseUrl, agentAccessToken);
      let policy: Record<string, unknown> = {};
      agent.on("rpc:request", (wire: unknown) => {
        const cmd = decodeAgentsCommandWirePayload<Record<string, unknown>>(wire);
        if (cmd.method === "client_token.getPolicy")
          agent.emit(
            "rpc:response",
            encodePayloadFrame({ jsonrpc: "2.0", id: cmd.id, result: policy }),
          );
      });
      try {
        await registerAgentAndWaitReady(agent, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        });
        for (const permissions of [
          { update: true },
          { insert: false, update: true },
          { insert: true, update: false },
        ]) {
          policy = { global_permissions: permissions, rules: [{ ...permissions }] };
          const command = (): object => ({
            method: "client_token.getPolicy",
            id: randomUUID(),
            params: { client_token: "fixture-only" },
          });
          const rest = await request(baseUrl)
            .post("/api/v1/agents/commands")
            .set("Authorization", "Bearer " + token)
            .send({ agentId: testAgentId, command: command() })
            .expect(200);
          const response = waitForAgentsCommandResponse<unknown>(consumer);
          consumer.emit("agents:command", { agentId: testAgentId, command: command() });
          for (const result of [rest.body, await response])
            expect(JSON.stringify(result)).toContain(JSON.stringify(policy));
        }
      } finally {
        agent.disconnect();
        consumer.disconnect();
      }
    });
    for (const transport of ["REST", "Socket", "relay"] as const) {
      it.each(["negotiated", "legacy", "invalid-clock"])(
        `preserves execution control deadlines through ${transport} (%s)`,
        async (mode) => {
          const previous = env.enableActionIoHomologation;
          const signing = {
            enabled: env.payloadSignOutbound,
            key: env.payloadSigningKey,
            id: env.payloadSigningKeyId,
          };
          overrideEnv("enableActionIoHomologation", true);
          overrideEnv("payloadSignOutbound", true);
          overrideEnv("payloadSigningKey", randomBytes(32).toString("hex"));
          overrideEnv("payloadSigningKeyId", "control-test");
          const agent = await connectAgent(baseUrl, agentAccessToken);
          // A distinct actor avoids consuming the shared suite's relay rate budget.
          const controlAccessToken = await createAdminAccessToken(baseUrl);
          const consumer = await connectConsumer(baseUrl, controlAccessToken);
          const received: Record<string, unknown>[] = [];
          let probes = 0;
          agent.on("rpc:clock.probe", (_payload: unknown, ack: (value: unknown) => void) => {
            probes++;
            ack(
              mode === "invalid-clock"
                ? {}
                : { version: 1, clock_id: "control-session", monotonic_ms: 1000 },
            );
          });
          agent.on("rpc:request", (wire: unknown) => {
            expect(isPayloadFrameEnvelope(wire) && wire.signature?.alg).toBe("hmac-sha256");
            const decoded = decodePayloadFrame(wire);
            if (!decoded.ok) return;
            const items = Array.isArray(decoded.value.data)
              ? decoded.value.data
              : [decoded.value.data];
            const responses = items.map((item: Record<string, unknown>) => {
              received.push(item);
              const meta = isRecord(item.meta) ? item.meta : {};
              const valid =
                mode === "legacy" ||
                item.method === "agent.getHealth" ||
                (meta.action_io_clock_id === "control-session" &&
                  Number(meta.action_io_remaining_ms) > 0 &&
                  Number(meta.action_io_monotonic_deadline_ms) > 1000);
              return {
                jsonrpc: "2.0",
                id: item.id,
                ...(valid
                  ? {
                      result: {
                        execution_id: "fixture-execution",
                        status: "completed",
                        exit_code: 0,
                      },
                    }
                  : {
                      error: {
                        code: -32000,
                        message: "Missing negotiated deadline",
                        data: { code: "ACTION_IO_REQUEST_EXPIRED" },
                      },
                    }),
              };
            });
            agent.emit(
              "rpc:response",
              encodePayloadFrame(Array.isArray(decoded.value.data) ? responses : responses[0]),
            );
          });
          try {
            await registerAgentAndWaitReady(agent, {
              protocols: ["jsonrpc-v2"],
              encodings: ["json"],
              compressions: ["none"],
              extensions: {
                agentActions: {
                  enabled: true,
                  version: 1,
                  ...(mode !== "legacy" ? { deadlineClock: 1 } : {}),
                },
              },
            });
            let conversationId: string | undefined;
            if (transport === "relay") {
              const started = waitForEvent<{ success: boolean; conversationId: string }>(
                consumer,
                "relay:conversation.started",
              );
              consumer.emit("relay:conversation.start", { agentId: testAgentId });
              const receipt = await started;
              expect(receipt.success).toBe(true);
              conversationId = receipt.conversationId;
            }
            for (const method of ["getExecution", "cancel", "batch"]) {
              const control = {
                jsonrpc: "2.0",
                method: `agent.action.${method === "batch" ? "getExecution" : method}`,
                id: randomUUID(),
                params: { execution_id: "fixture-execution" },
              };
              const command =
                method === "batch"
                  ? [
                      control,
                      { jsonrpc: "2.0", method: "agent.getHealth", id: randomUUID(), params: {} },
                    ]
                  : control;
              let response: unknown;
              if (transport === "REST") {
                const http = await request(baseUrl)
                  .post("/api/v1/agents/commands")
                  .set("Authorization", `Bearer ${controlAccessToken}`)
                  .send({ agentId: testAgentId, command });
                expect(http.status).toBe(mode === "invalid-clock" ? 408 : 200);
                response = http.body;
              } else if (transport === "Socket") {
                const pending = waitForEvent<unknown>(consumer, "agents:command_response");
                consumer.emit("agents:command", { agentId: testAgentId, command });
                response = decodeAgentsCommandWirePayload(await pending);
              } else {
                const pending = waitForEvent<unknown>(
                  consumer,
                  mode === "invalid-clock" || method === "batch"
                    ? "relay:rpc.accepted"
                    : "relay:rpc.response",
                );
                consumer.emit("relay:rpc.request", {
                  conversationId,
                  frame: encodePayloadFrame(command),
                });
                const raw = await pending;
                response = isPayloadFrameEnvelope(raw) ? decodeAgentsCommandWirePayload(raw) : raw;
              }
              const serialized = JSON.stringify(response);
              if (transport === "relay" && method === "batch")
                expect(serialized).toContain("does not support batch");
              else if (mode === "invalid-clock")
                expect(serialized).toContain("ACTION_IO_REQUEST_EXPIRED");
              else {
                expect(serialized).toContain("fixture-execution");
                expect(serialized).not.toContain("ACTION_IO_REQUEST_EXPIRED");
              }
            }
            expect(probes).toBe(mode === "legacy" ? 0 : transport === "relay" ? 2 : 3);
            expect(received).toHaveLength(
              mode === "invalid-clock" ? 0 : transport === "relay" ? 2 : 4,
            );
            for (const item of received) {
              const meta = item.meta as Record<string, unknown>;
              if (mode === "legacy" || item.method === "agent.getHealth")
                expect(meta.action_io_clock_id).toBeUndefined();
              else {
                expect(meta.action_io_clock_id).toBe("control-session");
                expect(Number(meta.action_io_monotonic_deadline_ms)).toBeLessThanOrEqual(31000);
              }
            }
          } finally {
            consumer.disconnect();
            agent.disconnect();
            overrideEnv("enableActionIoHomologation", previous);
            overrideEnv("payloadSignOutbound", signing.enabled);
            overrideEnv("payloadSigningKey", signing.key);
            overrideEnv("payloadSigningKeyId", signing.id);
          }
        },
      );
    }
    it("should connect with valid user token and receive connection:ready", async () => {
      const socket = await connectConsumer(baseUrl, accessToken);
      expect(socket.connected).toBe(true);
      socket.disconnect();
    });

    it("should reject connection without token when auth is required", async () => {
      await expect(
        new Promise<void>((resolve, reject) => {
          const socket = ioClient(`${baseUrl}/consumers`, { transports: ["websocket"] });
          socket.on("connect_error", (err) => {
            expect(err.message).toBeDefined();
            socket.disconnect();
            resolve();
          });
          socket.on("connection:ready", () => {
            socket.disconnect();
            reject(new Error("Expected connection to be rejected"));
          });
        }),
      ).resolves.toBeUndefined();
    });

    it("should respond to agents:command with validation error for invalid payload", async () => {
      const socket = await connectConsumer(baseUrl, accessToken);

      const responsePromise = waitForAgentsCommandResponse<{
        success: boolean;
        error?: { code: string };
      }>(socket);
      socket.emit("agents:command", { agentId: "invalid", command: {} });
      const response = await responsePromise;

      expect(response.success).toBe(false);
      expect(response.error?.code).toBeDefined();
      socket.disconnect();
    });

    it("should echo requestId when relay conversation start envelope is invalid", async () => {
      const socket = await connectConsumer(baseUrl, accessToken);

      try {
        const responsePromise = waitForEvent<{
          success: boolean;
          requestId?: string;
          error?: { code?: string };
        }>(socket, "relay:conversation.started");

        socket.emit("relay:conversation.start", {
          requestId: "req-invalid-conversation-start",
          agentId: "",
        });
        const response = await responsePromise;

        expect(response.success).toBe(false);
        expect(response.requestId).toBe("req-invalid-conversation-start");
        expect(response.error?.code).toBe("VALIDATION_ERROR");
      } finally {
        socket.disconnect();
      }
    });

    it("should not echo invalid requestId when relay conversation start envelope is invalid", async () => {
      const socket = await connectConsumer(baseUrl, accessToken);

      try {
        const responsePromise = waitForEvent<{
          success: boolean;
          requestId?: string;
          error?: { code?: string };
        }>(socket, "relay:conversation.started");

        socket.emit("relay:conversation.start", {
          requestId: "r".repeat(129),
          agentId: "",
        });
        const response = await responsePromise;

        expect(response.success).toBe(false);
        expect(response).not.toHaveProperty("requestId");
        expect(response.error?.code).toBe("VALIDATION_ERROR");
      } finally {
        socket.disconnect();
      }
    });

    it("should deny client agents:command when client has no approved access", async () => {
      if (!env.socketConsumerRoles.includes("client")) {
        return;
      }
      const socket = await connectConsumer(baseUrl, clientAccessToken);

      const responsePromise = waitForAgentsCommandResponse<{
        success: boolean;
        error?: { code?: string; statusCode?: number };
      }>(socket);
      socket.emit("agents:command", {
        agentId: testAgentId,
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: "client-denied-1",
          params: { sql: "SELECT 1", client_token: "client-test-token" },
        },
      });
      const response = await responsePromise;

      expect(response.success).toBe(false);
      expect(response.error?.code).toBe("AGENT_ACCESS_DENIED");
      expect(response.error?.statusCode).toBe(403);
      socket.disconnect();
    });

    it("should allow relay conversation for client when access is approved", async () => {
      if (!env.socketConsumerRoles.includes("client")) {
        return;
      }
      await repositories.clientAgentAccess.addAccess(clientId, testAgentId, new Date());
      const clientSocket = await connectConsumer(baseUrl, clientAccessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        });

        const startedPromise = waitForEvent<{
          success: boolean;
          conversationId?: string;
          agentId?: string;
          error?: { code?: string };
        }>(clientSocket, "relay:conversation.started");

        clientSocket.emit("relay:conversation.start", { agentId: testAgentId });
        const started = await startedPromise;
        expect(started.success).toBe(true);
        expect(started.conversationId).toBeDefined();
        expect(started.agentId).toBe(testAgentId);
      } finally {
        clientSocket.disconnect();
        agentSocket.disconnect();
      }
    });

    it("should notify the agent when the consumer explicitly ends a relay conversation", async () => {
      if (!env.socketConsumerRoles.includes("client")) {
        return;
      }
      await repositories.clientAgentAccess.addAccess(clientId, testAgentId, new Date());
      const clientSocket = await connectConsumer(baseUrl, clientAccessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        });

        const startedPromise = waitForEvent<{
          success: boolean;
          conversationId?: string;
        }>(clientSocket, "relay:conversation.started");
        clientSocket.emit("relay:conversation.start", { agentId: testAgentId });
        const started = await startedPromise;
        expect(started.success).toBe(true);
        expect(started.conversationId).toBeDefined();

        const consumerEndedPromise = waitForEvent<{
          success: boolean;
          requestId?: string;
          conversationId?: string;
          reason?: string;
        }>(clientSocket, "relay:conversation.ended");
        const agentEndedPromise = waitForEvent<{
          success: boolean;
          conversationId?: string;
          reason?: string;
        }>(agentSocket, "relay:conversation.ended");

        clientSocket.emit("relay:conversation.end", {
          conversationId: started.conversationId,
          requestId: "req-end-relay-integration",
        });

        const [consumerEnded, agentEnded] = await Promise.all([
          consumerEndedPromise,
          agentEndedPromise,
        ]);
        expect(consumerEnded).toMatchObject({
          success: true,
          requestId: "req-end-relay-integration",
          conversationId: started.conversationId,
          reason: "consumer_ended",
        });
        expect(agentEnded).toMatchObject({
          success: true,
          conversationId: started.conversationId,
          reason: "consumer_ended",
        });
      } finally {
        clientSocket.disconnect();
        agentSocket.disconnect();
      }
    });

    it("should allow relay conversation for admin without explicit ownership link", async () => {
      if (!env.socketConsumerRoles.includes("admin")) {
        return;
      }
      const adminAccessToken = await createAdminAccessToken(baseUrl);
      const adminSocket = await connectConsumer(baseUrl, adminAccessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        });

        const startedPromise = waitForEvent<{
          success: boolean;
          conversationId?: string;
          agentId?: string;
          error?: { code?: string };
        }>(adminSocket, "relay:conversation.started");
        adminSocket.emit("relay:conversation.start", { agentId: testAgentId });
        const started = await startedPromise;
        expect(started.success).toBe(true);
        expect(started.agentId).toBe(testAgentId);
      } finally {
        adminSocket.disconnect();
        agentSocket.disconnect();
      }
    });

    it("should deny new relay rpc requests after client access is revoked", async () => {
      if (!env.socketConsumerRoles.includes("client")) {
        return;
      }
      await repositories.clientAgentAccess.addAccess(clientId, testAgentId, new Date());
      const clientSocket = await connectConsumer(baseUrl, clientAccessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        });

        const startedPromise = waitForEvent<{
          success: boolean;
          conversationId?: string;
        }>(clientSocket, "relay:conversation.started");
        clientSocket.emit("relay:conversation.start", { agentId: testAgentId });
        const started = await startedPromise;
        expect(started.success).toBe(true);
        expect(started.conversationId).toBeDefined();

        await repositories.clientAgentAccess.removeAccess(clientId, testAgentId);
        container.agentAccessService.invalidateAccessCache("client", clientId, testAgentId);

        const accepted = await new Promise<{
          success: boolean;
          error?: { code?: string; statusCode?: number };
        }>((resolve) => {
          clientSocket.once("relay:rpc.accepted", resolve);
          clientSocket.emit("relay:rpc.request", {
            conversationId: started.conversationId,
            frame: encodePayloadFrame({
              jsonrpc: "2.0",
              id: "revoked-client-request",
              method: "sql.execute",
              params: { sql: "SELECT 1", client_token: "revoked-test-token" },
            }),
          });
        });

        expect(accepted.success).toBe(false);
        expect(accepted.error?.code).toBe("AGENT_ACCESS_DENIED");
        expect(accepted.error?.statusCode).toBe(403);
      } finally {
        clientSocket.disconnect();
        agentSocket.disconnect();
      }
    });

    it("should deny agents:command after user is blocked post-connect", async () => {
      const user = await createUserAccessToken(baseUrl);
      const blockedAgentId = randomUUID();
      await seedAgent({
        agentId: blockedAgentId,
        name: "Blocked Command Agent",
        cnpjCpf: `blocked-cmd-${blockedAgentId.slice(0, 8)}`,
      });
      await seedAgentBinding(user.userId, blockedAgentId);
      const socket = await connectConsumer(baseUrl, user.accessToken);

      try {
        await setUserStatus(user.userId, "blocked");

        const responsePromise = waitForAgentsCommandResponse<{
          success: boolean;
          error?: { code?: string; message?: string; statusCode?: number };
        }>(socket);
        socket.emit("agents:command", {
          agentId: blockedAgentId,
          command: {
            jsonrpc: "2.0",
            method: "sql.execute",
            id: "blocked-user-command",
            params: { sql: "SELECT 1" },
          },
        });
        const response = await responsePromise;

        expect(response.success).toBe(false);
        expect(response.error?.code).toBe("FORBIDDEN");
        expect(response.error?.statusCode).toBe(403);
        expect(response.error?.message).toContain("blocked");
      } finally {
        socket.disconnect();
      }
    });

    it("should deny relay conversation start after user is blocked post-connect", async () => {
      const user = await createUserAccessToken(baseUrl);
      const blockedAgentId = randomUUID();
      await seedAgent({
        agentId: blockedAgentId,
        name: "Blocked Relay Agent",
        cnpjCpf: `blocked-relay-${blockedAgentId.slice(0, 8)}`,
      });
      await seedAgentBinding(user.userId, blockedAgentId);
      const socket = await connectConsumer(baseUrl, user.accessToken);

      try {
        await setUserStatus(user.userId, "blocked");

        const response = await new Promise<{
          success: boolean;
          error?: { code?: string; message?: string; statusCode?: number };
        }>((resolve) => {
          socket.once("relay:conversation.started", resolve);
          socket.emit("relay:conversation.start", { agentId: blockedAgentId });
        });

        expect(response.success).toBe(false);
        expect(response.error?.code).toBe("FORBIDDEN");
        expect(response.error?.statusCode).toBe(403);
        expect(response.error?.message).toContain("blocked");
      } finally {
        socket.disconnect();
      }
    });

    it("should deny relay rpc requests after client is blocked during an active conversation", async () => {
      if (!env.socketConsumerRoles.includes("client")) {
        return;
      }

      const client = await createClientAccessToken(baseUrl, ownerEmail);
      await repositories.clientAgentAccess.addAccess(client.clientId, testAgentId, new Date());
      const clientSocket = await connectConsumer(baseUrl, client.accessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        });

        const startedPromise = waitForEvent<{
          success: boolean;
          conversationId?: string;
        }>(clientSocket, "relay:conversation.started");
        clientSocket.emit("relay:conversation.start", { agentId: testAgentId });
        const started = await startedPromise;
        expect(started.success).toBe(true);
        expect(started.conversationId).toBeDefined();

        await setClientStatus(client.clientId, "blocked");

        const accepted = await new Promise<{
          success: boolean;
          error?: { code?: string; message?: string; statusCode?: number };
        }>((resolve) => {
          clientSocket.once("relay:rpc.accepted", resolve);
          clientSocket.emit("relay:rpc.request", {
            conversationId: started.conversationId,
            frame: encodePayloadFrame({
              jsonrpc: "2.0",
              id: "blocked-client-request",
              method: "sql.execute",
              params: { sql: "SELECT 1", client_token: "blocked-client-token" },
            }),
          });
        });

        expect(accepted.success).toBe(false);
        expect(accepted.error?.code).toBe("FORBIDDEN");
        expect(accepted.error?.statusCode).toBe(403);
        expect(accepted.error?.message).toContain("blocked");
      } finally {
        clientSocket.disconnect();
        agentSocket.disconnect();
      }
    });

    it("should disconnect a user consumer socket when the account is blocked by admin", async () => {
      const user = await createUserAccessToken(baseUrl);
      const adminAccessToken = await createAdminAccessToken(baseUrl);
      const socket = await connectConsumer(baseUrl, user.accessToken);

      try {
        const appErrorPromise = waitForEvent<{ code?: string; message?: string }>(
          socket,
          "app:error",
          8_000,
        );
        const disconnectPromise = waitForEvent<string>(socket, "disconnect", 8_000);

        const response = await request(baseUrl)
          .patch(`/api/v1/admin/users/${user.userId}/status`)
          .set("Authorization", `Bearer ${adminAccessToken}`)
          .send({ status: "blocked" });

        expect(response.status).toBe(200);

        const [appError, disconnectReason] = await Promise.all([
          appErrorPromise,
          disconnectPromise,
        ]);
        expect(appError.code).toBe("ACCOUNT_BLOCKED");
        expect(disconnectReason).toBe("io server disconnect");
      } finally {
        if (socket.connected) {
          socket.disconnect();
        }
      }
    });

    it("should disconnect an agent socket when the owner account is blocked by admin", async () => {
      const unique = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
      const email = `socket-agent-owner-${unique}@test.com`;
      const password = "SocketAgentOwner1";
      const agentId = randomUUID();
      const registerRes = await request(baseUrl)
        .post("/api/v1/auth/register")
        .send({ email, password });
      expect(registerRes.status).toBe(201);
      await approveRegistrationByToken(baseUrl, registerRes.body.approvalToken as string);
      const adminAccessToken = await createAdminAccessToken(baseUrl);
      const agentLoginRes = await request(baseUrl).post("/api/v1/auth/agent-login").send({
        email,
        password,
        agentId,
      });
      expect(agentLoginRes.status).toBe(200);

      const socket = await connectAgent(baseUrl, agentLoginRes.body.accessToken as string);
      await registerAgentAndWaitReady(
        socket,
        {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        },
        agentId,
      );

      try {
        const appErrorPromise = waitForEvent<{ code?: string; message?: string }>(
          socket,
          "app:error",
          8_000,
        );
        const disconnectPromise = waitForEvent<string>(socket, "disconnect", 8_000);

        const response = await request(baseUrl)
          .patch(`/api/v1/admin/users/${registerRes.body.user.id as string}/status`)
          .set("Authorization", `Bearer ${adminAccessToken}`)
          .send({ status: "blocked" });

        expect(response.status).toBe(200);

        const [appError, disconnectReason] = await Promise.all([
          appErrorPromise,
          disconnectPromise,
        ]);
        expect(appError.code).toBe("ACCOUNT_BLOCKED");
        expect(disconnectReason).toBe("io server disconnect");
      } finally {
        if (socket.connected) {
          socket.disconnect();
        }
      }
    });

    it("should disconnect a client consumer socket when the owner blocks the client account", async () => {
      if (!env.socketConsumerRoles.includes("client")) {
        return;
      }

      const client = await createClientAccessToken(baseUrl, ownerEmail);
      const socket = await connectConsumer(baseUrl, client.accessToken);

      try {
        const appErrorPromise = waitForEvent<{ code?: string; message?: string }>(
          socket,
          "app:error",
          8_000,
        );
        const disconnectPromise = waitForEvent<string>(socket, "disconnect", 8_000);

        const response = await request(baseUrl)
          .patch(`/api/v1/me/clients/${client.clientId}/status`)
          .set("Authorization", `Bearer ${accessToken}`)
          .send({ status: "blocked" });

        expect(response.status).toBe(200);

        const [appError, disconnectReason] = await Promise.all([
          appErrorPromise,
          disconnectPromise,
        ]);
        expect(appError.code).toBe("ACCOUNT_BLOCKED");
        expect(disconnectReason).toBe("io server disconnect");
      } finally {
        if (socket.connected) {
          socket.disconnect();
        }
      }
    });

    it("should disconnect a client consumer socket when owner revokes approved agent access", async () => {
      if (!env.socketConsumerRoles.includes("client")) {
        return;
      }

      const client = await createClientAccessToken(baseUrl, ownerEmail);
      await repositories.clientAgentAccess.addAccess(client.clientId, testAgentId, new Date());
      const socket = await connectConsumer(baseUrl, client.accessToken);

      try {
        const appErrorPromise = waitForEvent<{ code?: string; message?: string }>(
          socket,
          "app:error",
          8_000,
        );
        const disconnectPromise = waitForEvent<string>(socket, "disconnect", 8_000);

        const response = await request(baseUrl)
          .delete(`/api/v1/me/agents/${testAgentId}/clients/${client.clientId}`)
          .set("Authorization", `Bearer ${accessToken}`);

        expect(response.status).toBe(200);

        const [appError, disconnectReason] = await Promise.all([
          appErrorPromise,
          disconnectPromise,
        ]);
        expect(appError.code).toBe("AGENT_ACCESS_REVOKED");
        expect(disconnectReason).toBe("io server disconnect");
      } finally {
        if (socket.connected) {
          socket.disconnect();
        }
      }
    });

    it("should disconnect a client consumer socket when the client removes its approved agent access", async () => {
      if (!env.socketConsumerRoles.includes("client")) {
        return;
      }

      const client = await createClientAccessToken(baseUrl, ownerEmail);
      await repositories.clientAgentAccess.addAccess(client.clientId, testAgentId, new Date());
      const socket = await connectConsumer(baseUrl, client.accessToken);

      try {
        const appErrorPromise = waitForEvent<{ code?: string; message?: string }>(
          socket,
          "app:error",
          8_000,
        );
        const disconnectPromise = waitForEvent<string>(socket, "disconnect", 8_000);

        const response = await request(baseUrl)
          .delete(`/api/v1/client/me/agents/${testAgentId}`)
          .set("Authorization", `Bearer ${client.accessToken}`);

        expect(response.status).toBe(200);

        const [appError, disconnectReason] = await Promise.all([
          appErrorPromise,
          disconnectPromise,
        ]);
        expect(appError.code).toBe("AGENT_ACCESS_REVOKED");
        expect(disconnectReason).toBe("io server disconnect");
      } finally {
        if (socket.connected) {
          socket.disconnect();
        }
      }
    });

    it("should correlate a JSON-RPC array independently of item ids and response order", async () => {
      const consumer = await connectConsumer(baseUrl, accessToken);
      const agent = await connectAgent(baseUrl, agentAccessToken);
      try {
        await registerAgentAndWaitReady(agent, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        });
        const ids = ["first-array", "second-array"];
        const received: unknown[] = [];
        agent.on("rpc:request", (wire: unknown) => {
          const decoded = decodePayloadFrame(wire);
          if (!decoded.ok || !Array.isArray(decoded.value.data)) return;
          received.push(decoded.value.data);
          agent.emit(
            "rpc:response",
            encodePayloadFrame(
              [...ids].reverse().map((id) => ({ id, jsonrpc: "2.0", result: { ok: true } })),
            ),
          );
        });
        const reply = waitForAgentsCommandResponse<{ requestId: string; clientRequestId?: string }>(
          consumer,
        );
        consumer.emit(
          "agents:command",
          encodePayloadFrame({
            agentId: testAgentId,
            clientRequestId: "array-request",
            command: ids.map((id) => ({ jsonrpc: "2.0", id, method: "rpc.discover" })),
          }),
        );
        const response = await reply;
        expect(response).toMatchObject({
          success: true,
          clientRequestId: "array-request",
          response: { type: "batch" },
        });
        expect([...ids, "array-request"]).not.toContain(response.requestId);
        expect(received).toHaveLength(1);
      } finally {
        agent.disconnect();
        consumer.disconnect();
      }
    });

    it("should correlate discovery and report an uncertain 503 after agent disconnect", async () => {
      const consumer = await connectConsumer(baseUrl, accessToken);
      const agent = await connectAgent(baseUrl, agentAccessToken);
      try {
        await registerAgentAndWaitReady(agent, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        });
        const probe = waitForAgentsCommandResponse(consumer);
        consumer.emit("agents:command", {
          agentId: testAgentId,
          clientRequestId: "probe",
          command: { method: "rpc.discover", id: null },
        });
        const accepted = await probe;
        const received = new Promise<void>((resolve) => {
          agent.on("rpc:request", (wire: unknown) => {
            const decoded = decodePayloadFrame(wire);
            if (
              decoded.ok &&
              isRecord(decoded.value.data) &&
              decoded.value.data.id === "interrupted"
            )
              resolve();
          });
        });
        const interrupted = waitForAgentsCommandResponse(consumer);
        consumer.emit("agents:command", {
          agentId: testAgentId,
          clientRequestId: "external",
          command: { method: "sql.execute", id: "interrupted", params: { sql: "SELECT 1" } },
        });
        await received;
        agent.disconnect();
        expect(await interrupted).toMatchObject({
          success: false,
          clientRequestId: "external",
          requestId: "interrupted",
          error: {
            code: "SERVICE_UNAVAILABLE",
            statusCode: 503,
            details: { commandDispatched: true, outcomeUnknown: true },
          },
        });
        expect(accepted).toMatchObject({
          success: true,
          clientRequestId: "probe",
          requestId: expect.any(String),
          response: { type: "notification" },
        });
      } finally {
        agent.disconnect();
        consumer.disconnect();
      }
    });

    it("should clear pending agents:command work when the consumer disconnects before agent response", async () => {
      const consumerSocket = await connectConsumer(baseUrl, accessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        });

        const firstRpcRequestPromise = waitForEvent<unknown>(agentSocket, "rpc:request", 8_000);
        consumerSocket.emit("agents:command", {
          agentId: testAgentId,
          command: {
            jsonrpc: "2.0",
            method: "sql.execute",
            id: "disconnect-cleanup-1",
            params: { sql: "SELECT 1" },
          },
        });

        const firstRawPayload = await firstRpcRequestPromise;
        const firstDecoded = decodePayloadFrame(firstRawPayload);
        expect(firstDecoded.ok).toBe(true);
        expect(hasRestPendingCorrelationId("disconnect-cleanup-1")).toBe(true);

        consumerSocket.disconnect();
        await vi.waitFor(() => {
          expect(hasRestPendingCorrelationId("disconnect-cleanup-1")).toBe(false);
        });
      } finally {
        if (agentSocket.connected) {
          agentSocket.disconnect();
        }
        if (consumerSocket.connected) {
          consumerSocket.disconnect();
        }
      }
    });

    it("should deny agents:stream_pull after client access is revoked", async () => {
      if (!env.socketConsumerRoles.includes("client")) {
        return;
      }

      const client = await createClientAccessToken(baseUrl, ownerEmail);
      await repositories.clientAgentAccess.addAccess(client.clientId, testAgentId, new Date());
      const clientSocket = await connectConsumer(baseUrl, client.accessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
          extensions: {
            streamingResults: true,
          },
        });

        const commandResponsePromise = waitForAgentsCommandResponse<{
          success: boolean;
          requestId?: string;
          streamId?: string;
        }>(clientSocket);

        agentSocket.once("rpc:request", (rawPayload: unknown) => {
          const decoded = decodePayloadFrame(rawPayload);
          if (!decoded.ok || !isRecord(decoded.value.data)) {
            return;
          }

          const requestId = toRequestId(decoded.value.data.id);
          if (!requestId) {
            return;
          }

          agentSocket.emit(
            "rpc:response",
            encodePayloadFrame({
              jsonrpc: "2.0",
              id: requestId,
              result: {
                stream_id: `stream-${requestId}`,
                row_count: 0,
              },
            }),
          );
        });

        clientSocket.emit("agents:command", {
          agentId: testAgentId,
          command: {
            jsonrpc: "2.0",
            method: "sql.execute",
            id: "legacy-stream-revoke-1",
            params: {
              sql: "SELECT 1",
              client_token: "legacy-stream-revoke-token",
            },
          },
        });

        const commandResponse = await commandResponsePromise;
        expect(commandResponse.success).toBe(true);
        expect(commandResponse.requestId).toBeDefined();

        await repositories.clientAgentAccess.removeAccess(client.clientId, testAgentId);
        container.agentAccessService.invalidateAccessCache("client", client.clientId, testAgentId);

        const pullResponsePromise = waitForAgentsStreamPullResponse<{
          success: boolean;
          error?: { code?: string; statusCode?: number };
        }>(clientSocket);
        clientSocket.emit("agents:stream_pull", {
          requestId: commandResponse.requestId,
          windowSize: 1,
        });
        const pullResponse = await pullResponsePromise;

        expect(pullResponse.success).toBe(false);
        expect(pullResponse.error?.code).toBe("AGENT_ACCESS_DENIED");
        expect(pullResponse.error?.statusCode).toBe(403);
      } finally {
        clientSocket.disconnect();
        agentSocket.disconnect();
      }
    });

    it("should deny relay stream pull after client access is revoked", async () => {
      if (!env.socketConsumerRoles.includes("client")) {
        return;
      }

      const client = await createClientAccessToken(baseUrl, ownerEmail);
      await repositories.clientAgentAccess.addAccess(client.clientId, testAgentId, new Date());
      const clientSocket = await connectConsumer(baseUrl, client.accessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
          extensions: {
            streamingResults: true,
          },
        });

        const startedPromise = waitForEvent<{ success: boolean; conversationId?: string }>(
          clientSocket,
          "relay:conversation.started",
        );
        clientSocket.emit("relay:conversation.start", { agentId: testAgentId });
        const started = await startedPromise;
        expect(started.success).toBe(true);
        expect(started.conversationId).toBeDefined();

        let acceptedRequestId = "";
        agentSocket.once("rpc:request", (rawPayload: unknown) => {
          const decoded = decodePayloadFrame(rawPayload);
          if (!decoded.ok || !isRecord(decoded.value.data)) {
            return;
          }

          const requestId = toRequestId(decoded.value.data.id);
          if (!requestId) {
            return;
          }
          acceptedRequestId = requestId;

          agentSocket.emit(
            "rpc:response",
            encodePayloadFrame({
              jsonrpc: "2.0",
              id: requestId,
              result: {
                stream_id: `relay-stream-${requestId}`,
              },
            }),
          );
        });

        const acceptedPromise = waitForEvent<{
          success: boolean;
          requestId?: string;
        }>(clientSocket, "relay:rpc.accepted");
        const responsePromise = waitForEvent<unknown>(clientSocket, "relay:rpc.response", 8_000);

        clientSocket.emit("relay:rpc.request", {
          conversationId: started.conversationId,
          frame: encodePayloadFrame({
            jsonrpc: "2.0",
            id: "relay-stream-revoke-1",
            method: "sql.execute",
            params: {
              sql: "SELECT 1",
              client_token: "relay-stream-revoke-token",
            },
          }),
        });

        const [accepted] = await Promise.all([acceptedPromise, responsePromise]);
        expect(accepted.success).toBe(true);
        expect(accepted.requestId).toBeDefined();
        expect(acceptedRequestId).toBeTruthy();

        await repositories.clientAgentAccess.removeAccess(client.clientId, testAgentId);
        container.agentAccessService.invalidateAccessCache("client", client.clientId, testAgentId);

        const pullResponse = await new Promise<{
          success: boolean;
          error?: { code?: string; statusCode?: number };
        }>((resolve) => {
          clientSocket.once("relay:rpc.stream.pull_response", resolve);
          clientSocket.emit("relay:rpc.stream.pull", {
            conversationId: started.conversationId,
            frame: encodePayloadFrame({
              request_id: accepted.requestId,
              window_size: 1,
            }),
          });
        });

        expect(pullResponse.success).toBe(false);
        expect(pullResponse.error?.code).toBe("AGENT_ACCESS_DENIED");
        expect(pullResponse.error?.statusCode).toBe(403);
      } finally {
        clientSocket.disconnect();
        agentSocket.disconnect();
      }
    });

    it("should return agent_offline before first registration over plain and framed agents:command", async () => {
      const { agentId } = await seedAgent({ name: "Offline socket target" });
      await seedAgentBinding(ownerUserId, agentId);
      const socket = await connectConsumer(baseUrl, accessToken);
      try {
        const body = { agentId, command: { method: "rpc.discover", id: "offline-first" } };
        for (const payload of [body, encodePayloadFrame(body)]) {
          const response = waitForAgentsCommandResponse(socket);
          socket.emit("agents:command", payload);
          expect(await response).toMatchObject({
            success: true,
            requestId: body.command.id,
            response: {
              success: false,
              item: { id: body.command.id, error: { code: -32000, message: "agent_offline" } },
            },
          });
        }
      } finally {
        socket.disconnect();
      }
    });

    it("should respond to agents:command with agent not found for non-existent agent", async () => {
      const socket = await connectConsumer(baseUrl, accessToken);

      const responsePromise = waitForAgentsCommandResponse<{
        success: boolean;
        error?: { code: string };
      }>(socket);
      socket.emit("agents:command", {
        agentId: "00000000-0000-0000-0000-000000000000",
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          params: { sql: "SELECT 1", client_token: "test" },
        },
      });
      const response = await responsePromise;

      expect(response.success).toBe(false);
      expect(response.error?.code).toMatch(/NOT_FOUND|COMMAND_FAILED/);
      socket.disconnect();
    });

    it("should assign JSON-RPC id for agents:command without id and return normalized success", async () => {
      const consumerSocket = await connectConsumer(baseUrl, accessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        });

        const rpcHandled = new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error("Timed out waiting for rpc:request")),
            8_000,
          );

          agentSocket.once("rpc:request", (rawPayload: unknown) => {
            const decoded = decodePayloadFrame(rawPayload);
            if (!decoded.ok || !isRecord(decoded.value.data)) {
              clearTimeout(timeout);
              reject(new Error("Invalid rpc:request payload"));
              return;
            }

            const wireId = toRequestId(decoded.value.data.id);
            if (!wireId || !/^[0-9a-f-]{36}$/i.test(wireId)) {
              clearTimeout(timeout);
              reject(new Error("Expected auto-generated UUID in command.id"));
              return;
            }

            agentSocket.emit(
              "rpc:response",
              encodePayloadFrame({
                jsonrpc: "2.0",
                id: wireId,
                result: { ok: true, via: "socket-bridge-auto-id" },
              }),
            );

            clearTimeout(timeout);
            resolve();
          });
        });

        const commandResponsePromise = waitForAgentsCommandResponse<{
          success: boolean;
          requestId?: string;
          response?: { type?: string; item?: { result?: { via?: string } } };
        }>(consumerSocket);

        consumerSocket.emit("agents:command", {
          agentId: testAgentId,
          command: {
            jsonrpc: "2.0",
            method: "sql.execute",
            params: {
              sql: "SELECT 1",
              client_token: "token-value",
            },
          },
        });

        const [, response] = await Promise.all([rpcHandled, commandResponsePromise]);

        expect(response.success).toBe(true);
        expect(response.requestId).toBeDefined();
        expect(response.response?.type).toBe("single");
        expect(response.response?.item?.result?.via).toBe("socket-bridge-auto-id");
      } finally {
        consumerSocket.disconnect();
        agentSocket.disconnect();
      }
    });

    it("should return replay_detected for repeated agents:command id without a second dispatch", async () => {
      const consumerSocket = await connectConsumer(baseUrl, accessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        });

        const rpcId = `socket-replay-${randomUUID()}`;
        let dispatchCount = 0;
        const onRpcRequest = (rawPayload: unknown): void => {
          const decoded = decodePayloadFrame(rawPayload);
          if (!decoded.ok || !isRecord(decoded.value.data)) {
            return;
          }

          const requestId = toRequestId(decoded.value.data.id);
          if (requestId !== rpcId) {
            return;
          }

          dispatchCount += 1;
          agentSocket.emit(
            "rpc:response",
            encodePayloadFrame({
              jsonrpc: "2.0",
              id: requestId,
              result: { ok: true, dispatchCount },
            }),
          );
        };
        agentSocket.on("rpc:request", onRpcRequest);

        const emitCommand = (): void => {
          consumerSocket.emit("agents:command", {
            agentId: testAgentId,
            command: {
              jsonrpc: "2.0",
              id: rpcId,
              method: "sql.execute",
              params: {
                sql: "SELECT 1",
                client_token: "token-value",
              },
            },
          });
        };

        const firstResponsePromise = waitForAgentsCommandResponse<{
          success: boolean;
          response?: { success?: boolean; item?: { result?: { dispatchCount?: number } } };
        }>(consumerSocket);
        emitCommand();
        const firstResponse = await firstResponsePromise;
        expect(firstResponse.success).toBe(true);
        expect(firstResponse.response?.success).toBe(true);
        expect(firstResponse.response?.item?.result?.dispatchCount).toBe(1);
        expect(dispatchCount).toBe(1);

        const secondResponsePromise = waitForAgentsCommandResponse<{
          success: boolean;
          response?: {
            type?: string;
            success?: boolean;
            item?: { error?: { code?: number; data?: { reason?: string } } };
          };
        }>(consumerSocket);
        emitCommand();
        const secondResponse = await secondResponsePromise;

        expect(secondResponse.success).toBe(true);
        expect(secondResponse.response?.type).toBe("single");
        expect(secondResponse.response?.success).toBe(false);
        expect(secondResponse.response?.item?.error?.code).toBe(-32014);
        expect(secondResponse.response?.item?.error?.data?.reason).toBe("replay_detected");
        expect(dispatchCount).toBe(1);

        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(dispatchCount).toBe(1);
        agentSocket.off("rpc:request", onRpcRequest);
      } finally {
        consumerSocket.disconnect();
        agentSocket.disconnect();
      }
    });

    it("should stream agent chunks to consumer and allow stream pull", async () => {
      const consumerSocket = await connectConsumer(baseUrl, accessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        let streamIdForTest = "";
        let requestIdForTest = "";
        let pullCount = 0;

        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
          extensions: {
            streamingResults: true,
          },
        });

        const pullPayloadPromise = waitForEvent<unknown>(agentSocket, "rpc:stream.pull");
        const commandResponsePromise = waitForAgentsCommandResponse<{
          success: boolean;
          requestId?: string;
          streamId?: string;
          response?: Record<string, unknown>;
        }>(consumerSocket);
        const chunkEventsPromise = new Promise<readonly Record<string, unknown>[]>(
          (resolve, reject) => {
            const collected: Record<string, unknown>[] = [];
            const timeout = setTimeout(() => {
              consumerSocket.off("agents:command_stream_chunk", onChunk);
              reject(new Error("Timed out waiting for stream chunk events"));
            }, 8_000);

            const onChunk = (rawPayload: unknown): void => {
              collected.push(decodeAgentsCommandWirePayload<Record<string, unknown>>(rawPayload));

              if (collected.length >= 1) {
                clearTimeout(timeout);
                consumerSocket.off("agents:command_stream_chunk", onChunk);
                resolve(collected);
              }
            };

            consumerSocket.on("agents:command_stream_chunk", onChunk);
          },
        );
        const completeEventPromise = waitForEvent<unknown>(
          consumerSocket,
          "agents:command_stream_complete",
        ).then(decodeAgentsCommandWirePayload<Record<string, unknown>>);
        const pullResponsePromise = waitForAgentsStreamPullResponse<{
          success: boolean;
          requestId?: string;
          streamId?: string;
          windowSize?: number;
        }>(consumerSocket);

        agentSocket.on("rpc:request", (rawPayload: unknown) => {
          const decoded = decodePayloadFrame(rawPayload);
          if (!decoded.ok || !isRecord(decoded.value.data)) {
            return;
          }

          const requestId = toRequestId(decoded.value.data.id);
          if (!requestId) {
            return;
          }
          requestIdForTest = requestId;
          streamIdForTest = `stream-${requestId}`;

          agentSocket.emit(
            "rpc:response",
            encodePayloadFrame({
              jsonrpc: "2.0",
              id: requestId,
              result: {
                stream_id: streamIdForTest,
                row_count: 0,
              },
            }),
          );

          agentSocket.emit(
            "rpc:chunk",
            encodePayloadFrame({
              stream_id: streamIdForTest,
              request_id: requestId,
              chunk_index: 0,
              rows: [{ id: 1, name: "alpha" }],
            }),
          );
        });

        pullPayloadPromise.then((payload) => {
          const decoded = decodePayloadFrame(payload);
          if (!decoded.ok || !isRecord(decoded.value.data)) {
            return;
          }

          const receivedRequestId = toRequestId(decoded.value.data.request_id);
          const receivedStreamId = toRequestId(decoded.value.data.stream_id);
          if (!receivedRequestId || !receivedStreamId) {
            return;
          }
          pullCount += 1;

          agentSocket.emit(
            "rpc:chunk",
            encodePayloadFrame({
              stream_id: receivedStreamId,
              request_id: receivedRequestId,
              chunk_index: 1,
              rows: [{ id: 2, name: "beta" }],
            }),
          );

          agentSocket.emit(
            "rpc:complete",
            encodePayloadFrame({
              stream_id: receivedStreamId,
              request_id: receivedRequestId,
              total_rows: 2,
            }),
          );
        });

        consumerSocket.emit("agents:command", {
          agentId: testAgentId,
          command: {
            jsonrpc: "2.0",
            method: "sql.execute",
            id: "stream-request-1",
            params: {
              sql: "SELECT * FROM users ORDER BY id",
              client_token: "token-value",
            },
          },
        });

        const commandResponse = await commandResponsePromise;
        expect(commandResponse.success).toBe(true);
        expect(commandResponse.requestId).toBeDefined();
        expect(commandResponse.streamId).toBeDefined();

        streamIdForTest = commandResponse.streamId ?? "";
        requestIdForTest = commandResponse.requestId ?? "";
        expect(requestIdForTest).not.toBe("");

        consumerSocket.emit("agents:stream_pull", {
          requestId: requestIdForTest,
          windowSize: 2,
        });

        const [pullResponse, pullPayloadRaw] = await Promise.all([
          pullResponsePromise,
          pullPayloadPromise,
        ]);
        expect(pullResponse.success).toBe(true);
        expect(pullResponse.streamId).toBe(streamIdForTest);
        expect(pullResponse.windowSize).toBe(2);

        const decodedPullPayload = decodePayloadFrame(pullPayloadRaw);
        expect(decodedPullPayload.ok).toBe(true);
        const pullPayload =
          decodedPullPayload.ok && isRecord(decodedPullPayload.value.data)
            ? decodedPullPayload.value.data
            : null;
        expect(pullPayload).not.toBeNull();

        const [chunkEvents, completeEvent] = await Promise.all([
          chunkEventsPromise,
          completeEventPromise,
        ]);

        expect(commandResponse.streamId).toBe(streamIdForTest);

        expect(toRequestId(pullPayload?.request_id)).toBe(requestIdForTest);
        expect(toRequestId(pullPayload?.stream_id)).toBe(streamIdForTest);
        expect(pullPayload?.window_size).toBe(2);

        expect(chunkEvents.length).toBeGreaterThanOrEqual(1);
        expect(toRequestId(chunkEvents[0]?.request_id)).toBe(requestIdForTest);
        expect(toRequestId(completeEvent.request_id)).toBe(requestIdForTest);
        expect(toRequestId(completeEvent.stream_id)).toBe(streamIdForTest);
        expect(pullCount).toBe(1);
      } finally {
        agentSocket.disconnect();
        consumerSocket.disconnect();
      }
    });

    it("should isolate relay conversations for multiple consumers connected to the same agent", async () => {
      const consumerA = await connectConsumer(baseUrl, accessToken);
      const consumerB = await connectConsumer(baseUrl, accessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
          extensions: {
            streamingResults: true,
          },
        });

        const startedA = waitForEvent<{ success: boolean; conversationId: string }>(
          consumerA,
          "relay:conversation.started",
        );
        consumerA.emit("relay:conversation.start", { agentId: testAgentId });

        const startedB = waitForEvent<{ success: boolean; conversationId: string }>(
          consumerB,
          "relay:conversation.started",
        );
        consumerB.emit("relay:conversation.start", { agentId: testAgentId });

        const [conversationA, conversationB] = await Promise.all([startedA, startedB]);
        expect(conversationA.success).toBe(true);
        expect(conversationB.success).toBe(true);
        expect(conversationA.conversationId).not.toBe(conversationB.conversationId);

        let foreignMessageInA = false;
        let foreignMessageInB = false;

        consumerA.on("relay:rpc.response", (rawPayload: unknown) => {
          const decoded = decodePayloadFrame(rawPayload);
          if (!decoded.ok || !isRecord(decoded.value.data)) {
            return;
          }

          const result = isRecord(decoded.value.data.result) ? decoded.value.data.result : null;
          const responseConversationId = toRequestId(result?.conversation_id);
          if (responseConversationId && responseConversationId !== conversationA.conversationId) {
            foreignMessageInA = true;
          }
        });

        consumerB.on("relay:rpc.response", (rawPayload: unknown) => {
          const decoded = decodePayloadFrame(rawPayload);
          if (!decoded.ok || !isRecord(decoded.value.data)) {
            return;
          }

          const result = isRecord(decoded.value.data.result) ? decoded.value.data.result : null;
          const responseConversationId = toRequestId(result?.conversation_id);
          if (responseConversationId && responseConversationId !== conversationB.conversationId) {
            foreignMessageInB = true;
          }
        });

        agentSocket.on("rpc:request", (rawPayload: unknown) => {
          const decoded = decodePayloadFrame(rawPayload);
          if (!decoded.ok || !isRecord(decoded.value.data)) {
            return;
          }

          const requestId = toRequestId(decoded.value.data.id);
          if (!requestId) {
            return;
          }

          const params = isRecord(decoded.value.data.params) ? decoded.value.data.params : null;
          const clientToken =
            typeof params?.client_token === "string" ? params.client_token : undefined;
          const conversationId =
            clientToken === "token-a"
              ? conversationA.conversationId
              : clientToken === "token-b"
                ? conversationB.conversationId
                : null;
          if (conversationId === null) {
            return;
          }

          agentSocket.emit(
            "rpc:response",
            encodePayloadFrame({
              jsonrpc: "2.0",
              id: requestId,
              result: {
                conversation_id: conversationId,
                ok: true,
              },
            }),
          );
        });

        const acceptedA = waitForEvent<{ success: boolean; requestId?: string }>(
          consumerA,
          "relay:rpc.accepted",
        );
        const acceptedB = waitForEvent<{ success: boolean; requestId?: string }>(
          consumerB,
          "relay:rpc.accepted",
        );
        const responseA = waitForEvent<unknown>(consumerA, "relay:rpc.response", 8_000);
        const responseB = waitForEvent<unknown>(consumerB, "relay:rpc.response", 8_000);

        consumerA.emit("relay:rpc.request", {
          conversationId: conversationA.conversationId,
          frame: encodePayloadFrame({
            jsonrpc: "2.0",
            method: "sql.execute",
            params: {
              sql: "SELECT 1",
              client_token: "token-a",
            },
          }),
        });
        consumerB.emit("relay:rpc.request", {
          conversationId: conversationB.conversationId,
          frame: encodePayloadFrame({
            jsonrpc: "2.0",
            method: "sql.execute",
            params: {
              sql: "SELECT 1",
              client_token: "token-b",
            },
          }),
        });

        const [acceptedPayloadA, acceptedPayloadB, rawResponseA, rawResponseB] = await Promise.all([
          acceptedA,
          acceptedB,
          responseA,
          responseB,
        ]);
        expect(acceptedPayloadA.success).toBe(true);
        expect(acceptedPayloadB.success).toBe(true);

        const decodedA = decodePayloadFrame(rawResponseA);
        const decodedB = decodePayloadFrame(rawResponseB);
        expect(decodedA.ok).toBe(true);
        expect(decodedB.ok).toBe(true);

        const responseDataA =
          decodedA.ok && isRecord(decodedA.value.data) ? decodedA.value.data : null;
        const responseDataB =
          decodedB.ok && isRecord(decodedB.value.data) ? decodedB.value.data : null;
        const resultA =
          responseDataA && isRecord(responseDataA.result) ? responseDataA.result : null;
        const resultB =
          responseDataB && isRecord(responseDataB.result) ? responseDataB.result : null;

        expect(toRequestId(resultA?.conversation_id)).toBe(conversationA.conversationId);
        expect(toRequestId(resultB?.conversation_id)).toBe(conversationB.conversationId);

        await new Promise<void>((resolve) => setTimeout(resolve, 250));
        expect(foreignMessageInA).toBe(false);
        expect(foreignMessageInB).toBe(false);
      } finally {
        agentSocket.disconnect();
        consumerA.disconnect();
        consumerB.disconnect();
      }
    });

    it("should relay execution_mode preserve and normalize preserve_sql before sending to agent", async () => {
      const consumerSocket = await connectConsumer(baseUrl, accessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        });

        const startedPromise = waitForEvent<{ success: boolean; conversationId: string }>(
          consumerSocket,
          "relay:conversation.started",
        );
        consumerSocket.emit("relay:conversation.start", { agentId: testAgentId });
        const started = await startedPromise;
        expect(started.success).toBe(true);

        const acceptedPromise = waitForEvent<{ success: boolean }>(
          consumerSocket,
          "relay:rpc.accepted",
        );
        const rpcRequestPromise = waitForEvent<unknown>(agentSocket, "rpc:request", 8_000);
        const responsePromise = waitForEvent<unknown>(consumerSocket, "relay:rpc.response", 8_000);

        consumerSocket.emit("relay:rpc.request", {
          conversationId: started.conversationId,
          frame: encodePayloadFrame({
            jsonrpc: "2.0",
            method: "sql.execute",
            id: "relay-exec-mode-1",
            params: {
              sql: "SELECT 1",
              client_token: "token",
              options: { execution_mode: "preserve" },
            },
          }),
        });

        const [accepted, rawPayload] = await Promise.all([acceptedPromise, rpcRequestPromise]);
        expect(accepted.success).toBe(true);

        const decoded = decodePayloadFrame(rawPayload);
        expect(decoded.ok).toBe(true);
        const data = decoded.ok && isRecord(decoded.value.data) ? decoded.value.data : null;
        const params = data && isRecord(data.params) ? data.params : {};
        const options = isRecord(params.options) ? params.options : {};
        expect(options.execution_mode).toBe("preserve");

        const requestId = toRequestId(data?.id);
        expect(requestId).toBeDefined();

        agentSocket.emit(
          "rpc:response",
          encodePayloadFrame({
            jsonrpc: "2.0",
            id: requestId,
            result: {
              execution_id: "exec-relay-1",
              started_at: new Date().toISOString(),
              finished_at: new Date().toISOString(),
              sql_handling_mode: "preserve",
              rows: [],
              row_count: 0,
              affected_rows: 0,
              column_metadata: [],
            },
          }),
        );

        const response = await responsePromise;
        const responseDecoded = decodePayloadFrame(response);
        expect(responseDecoded.ok).toBe(true);
        const result =
          responseDecoded.ok && isRecord(responseDecoded.value.data)
            ? responseDecoded.value.data.result
            : null;
        expect(isRecord(result) ? result.sql_handling_mode : null).toBe("preserve");
      } finally {
        agentSocket.disconnect();
        consumerSocket.disconnect();
      }
    });

    it("should deduplicate relay requests with the same client request id in a conversation", async () => {
      const consumerSocket = await connectConsumer(baseUrl, accessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
          extensions: {
            streamingResults: true,
          },
        });

        const startedPromise = waitForEvent<{ success: boolean; conversationId: string }>(
          consumerSocket,
          "relay:conversation.started",
        );
        consumerSocket.emit("relay:conversation.start", { agentId: testAgentId });
        const started = await startedPromise;
        expect(started.success).toBe(true);

        let rpcRequestCount = 0;
        agentSocket.on("rpc:request", (rawPayload: unknown) => {
          rpcRequestCount += 1;

          const decoded = decodePayloadFrame(rawPayload);
          if (!decoded.ok || !isRecord(decoded.value.data)) {
            return;
          }
          const requestId = toRequestId(decoded.value.data.id);
          if (!requestId) {
            return;
          }

          agentSocket.emit(
            "rpc:response",
            encodePayloadFrame({
              jsonrpc: "2.0",
              id: requestId,
              result: {
                ok: true,
              },
            }),
          );
        });

        const acceptedFirst = waitForEvent<{
          success: boolean;
          requestId?: string;
          deduplicated?: boolean;
        }>(consumerSocket, "relay:rpc.accepted");
        const responsePromise = waitForEvent<unknown>(consumerSocket, "relay:rpc.response", 8_000);

        consumerSocket.emit("relay:rpc.request", {
          conversationId: started.conversationId,
          frame: encodePayloadFrame({
            jsonrpc: "2.0",
            id: "client-dup-1",
            method: "sql.execute",
            params: {
              sql: "SELECT 1",
              client_token: "dup-token",
            },
          }),
        });

        const firstAccepted = await acceptedFirst;
        expect(firstAccepted.success).toBe(true);
        expect(firstAccepted.requestId).toBeDefined();
        expect(firstAccepted.deduplicated).not.toBe(true);

        const acceptedSecond = waitForEvent<{
          success: boolean;
          requestId?: string;
          deduplicated?: boolean;
        }>(consumerSocket, "relay:rpc.accepted");

        consumerSocket.emit("relay:rpc.request", {
          conversationId: started.conversationId,
          frame: encodePayloadFrame({
            jsonrpc: "2.0",
            id: "client-dup-1",
            method: "sql.execute",
            params: {
              sql: "SELECT 1",
              client_token: "dup-token",
            },
          }),
        });

        const secondAccepted = await acceptedSecond;
        expect(secondAccepted.success).toBe(true);
        expect(secondAccepted.requestId).toBe(firstAccepted.requestId);
        expect(secondAccepted.deduplicated).toBe(true);

        await responsePromise;
        await new Promise<void>((resolve) => setTimeout(resolve, 150));
        expect(rpcRequestCount).toBe(1);
      } finally {
        agentSocket.disconnect();
        consumerSocket.disconnect();
      }
    });

    it("delivers automatic SQL frames sent before the response with client ID echo", async () => {
      const client = await createClientAccessToken(baseUrl, ownerEmail);
      await repositories.clientAgentAccess.addAccess(client.clientId, testAgentId, new Date());
      const consumer = await connectConsumer(baseUrl, client.accessToken);
      const agent = await connectAgent(baseUrl, agentAccessToken);
      try {
        await registerAgentAndWaitReady(agent, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["gzip", "none"],
          extensions: { streamingResults: true, clientRequestIdEcho: "v1" },
        });
        const started = waitForEvent<{ conversationId: string }>(
          consumer,
          "relay:conversation.started",
        );
        consumer.emit("relay:conversation.start", { agentId: testAgentId });
        const { conversationId } = await started;
        const pending = waitForEvent<unknown>(agent, "rpc:request");
        const id = "automatic-sql-500";
        consumer.emit("relay:rpc.request", {
          conversationId,
          frame: encodePayloadFrame({
            jsonrpc: "2.0",
            id,
            method: "sql.execute",
            params: { sql: "SELECT 1", client_token: "fixture", options: { max_rows: 500 } },
          }),
        });
        const command = decodeAgentsCommandWirePayload<{
          id: string;
          meta: { request_id: string };
        }>(await pending);
        expect(command.id).toBe(id);
        const requestId = command.meta.request_id;
        expect(requestId).not.toBe(id);
        const stream_id = `stream-${requestId}`;
        const ids = { stream_id, request_id: requestId };
        const rows = [{ n: 1 }, { n: 2 }];
        const response = waitForEvent<unknown>(consumer, "relay:rpc.response");
        agent.emit(
          "rpc:chunk",
          encodePayloadFrame({ ...ids, chunk_index: 0, rows }, { requestId }),
        );
        agent.emit(
          "rpc:complete",
          encodePayloadFrame({ ...ids, total_rows: rows.length }, { requestId }),
        );
        agent.emit(
          "rpc:response",
          encodePayloadFrame(
            { jsonrpc: "2.0", id, result: { rows: [], stream_id, row_count: 0 } },
            { requestId },
          ),
        );
        expect(decodeAgentsCommandWirePayload(await response)).toMatchObject({
          id,
          result: { stream_id },
        });
        const chunk = waitForEvent<unknown>(consumer, "relay:rpc.chunk");
        const complete = waitForEvent<unknown>(consumer, "relay:rpc.complete");
        consumer.emit("relay:rpc.stream.pull", {
          conversationId,
          frame: encodePayloadFrame({ ...ids, window_size: 1 }),
        });
        const [first, last] = await Promise.all([chunk, complete]);
        expect(decodeAgentsCommandWirePayload(first)).toMatchObject({
          ...ids,
          chunk_index: 0,
          rows,
        });
        expect(decodeAgentsCommandWirePayload(last)).toMatchObject({ ...ids, total_rows: 2 });
      } finally {
        agent.disconnect();
        consumer.disconnect();
        await repositories.clientAgentAccess.removeAccess(client.clientId, testAgentId);
        container.agentAccessService.invalidateAccessCache("client", client.clientId, testAgentId);
      }
    });

    it("should support relay contract with gzip frames, ack and stream pull", async () => {
      const consumerSocket = await connectConsumer(baseUrl, accessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["gzip", "none"],
          extensions: {
            streamingResults: true,
          },
        });

        const startedPromise = waitForEvent<{ success: boolean; conversationId: string }>(
          consumerSocket,
          "relay:conversation.started",
        );
        consumerSocket.emit("relay:conversation.start", { agentId: testAgentId });
        const started = await startedPromise;
        expect(started.success).toBe(true);

        let routedRequestId = "";
        let streamId = "";

        const acceptedPromise = waitForEvent<{
          success: boolean;
          requestId?: string;
          error?: { code?: string; message?: string; statusCode?: number };
        }>(consumerSocket, "relay:rpc.accepted");
        const ackPromise = waitForEvent<unknown>(consumerSocket, "relay:rpc.request_ack");
        const responsePromise = waitForEvent<unknown>(consumerSocket, "relay:rpc.response");

        const receivedChunks: unknown[] = [];
        consumerSocket.on("relay:rpc.chunk", (payload: unknown) => {
          receivedChunks.push(payload);
        });

        agentSocket.once("rpc:request", (rawPayload: unknown) => {
          const decoded = decodePayloadFrame(rawPayload);
          if (!decoded.ok || !isRecord(decoded.value.data)) {
            return;
          }

          const requestId = toRequestId(decoded.value.data.id);
          if (!requestId) {
            return;
          }
          routedRequestId = requestId;
          streamId = `stream-${requestId}`;

          agentSocket.emit(
            "rpc:request_ack",
            encodePayloadFrame(
              {
                request_id: requestId,
                received_at: new Date().toISOString(),
              },
              { compressionThreshold: 1 },
            ),
          );

          agentSocket.emit(
            "rpc:response",
            encodePayloadFrame(
              {
                jsonrpc: "2.0",
                id: requestId,
                result: {
                  stream_id: streamId,
                  // Hub re-encodes with default threshold (4096) + auto gzip; payload must stay
                  // below max inflation ratio (see HUB_PAYLOAD_FRAME_MAX_INFLATION_RATIO), so avoid
                  // trivially compressible strings that gzip "too well" and fall back to cmp "none".
                  note: randomBytes(3200).toString("base64"),
                },
              },
              { compressionThreshold: 1, compressionPolicy: "always_gzip" },
            ),
          );

          agentSocket.emit(
            "rpc:chunk",
            encodePayloadFrame(
              {
                stream_id: streamId,
                request_id: requestId,
                chunk_index: 0,
                rows: [{ row: 1, payload: randomBytes(3000).toString("base64") }],
              },
              { compressionThreshold: 1, compressionPolicy: "always_gzip" },
            ),
          );
        });

        consumerSocket.emit("relay:rpc.request", {
          conversationId: started.conversationId,
          frame: encodePayloadFrame(
            {
              jsonrpc: "2.0",
              id: "client-relay-gzip-1",
              method: "sql.execute",
              params: {
                sql: "SELECT * FROM users",
                client_token: "relay-gzip-token",
                params: { placeholder: makeLargeText(4000) },
              },
            },
            { compressionThreshold: 1 },
          ),
        });

        const accepted = await acceptedPromise;
        if (!accepted.success) {
          throw new Error(`relay:rpc.accepted failed: ${JSON.stringify(accepted.error ?? null)}`);
        }
        expect(accepted.success).toBe(true);
        expect(accepted.requestId).toBeDefined();

        const [rawAck, rawResponse] = await Promise.all([ackPromise, responsePromise]);
        const decodedAck = decodePayloadFrame(rawAck);
        const decodedResponse = decodePayloadFrame(rawResponse);

        expect(decodedAck.ok).toBe(true);
        expect(decodedResponse.ok).toBe(true);
        if (decodedAck.ok) {
          expect(decodedAck.value.frame.cmp).toBe("none");
        }
        if (decodedResponse.ok) {
          expect(decodedResponse.value.frame.cmp).toBe("gzip");
        }

        await new Promise<void>((resolve) => setTimeout(resolve, 200));
        expect(receivedChunks.length).toBe(0);

        const pullResponsePromise = waitForEvent<{
          success: boolean;
          requestId?: string;
          streamId?: string;
          windowSize?: number;
        }>(consumerSocket, "relay:rpc.stream.pull_response");
        const agentPullPayloadPromise = waitForEvent<unknown>(agentSocket, "rpc:stream.pull");
        const completePromise = waitForEvent<unknown>(consumerSocket, "relay:rpc.complete", 8_000);

        consumerSocket.emit("relay:rpc.stream.pull", {
          conversationId: started.conversationId,
          frame: encodePayloadFrame(
            {
              request_id: accepted.requestId,
              window_size: 2,
            },
            { compressionThreshold: 1 },
          ),
        });

        const pullResponse = await pullResponsePromise;
        expect(pullResponse.success).toBe(true);
        expect(pullResponse.windowSize).toBe(2);

        const rawAgentPull = await agentPullPayloadPromise;
        const decodedAgentPull = decodePayloadFrame(rawAgentPull);
        expect(decodedAgentPull.ok).toBe(true);

        agentSocket.emit(
          "rpc:chunk",
          encodePayloadFrame(
            {
              stream_id: streamId,
              request_id: routedRequestId,
              chunk_index: 1,
              rows: [{ row: 2, payload: randomBytes(3000).toString("base64") }],
            },
            { compressionThreshold: 1, compressionPolicy: "always_gzip" },
          ),
        );
        agentSocket.emit(
          "rpc:complete",
          encodePayloadFrame(
            {
              stream_id: streamId,
              request_id: routedRequestId,
              total_rows: 2,
            },
            { compressionThreshold: 1 },
          ),
        );

        const rawComplete = await completePromise;
        const decodedComplete = decodePayloadFrame(rawComplete);
        expect(decodedComplete.ok).toBe(true);
        if (decodedComplete.ok) {
          expect(decodedComplete.value.frame.cmp).toBe("none");
        }

        await new Promise<void>((resolve) => setTimeout(resolve, 200));
        expect(receivedChunks.length).toBeGreaterThanOrEqual(2);
        const decodedFirstChunk = decodePayloadFrame(receivedChunks[0]);
        expect(decodedFirstChunk.ok).toBe(true);
        if (decodedFirstChunk.ok) {
          expect(decodedFirstChunk.value.frame.cmp).toBe("gzip");
          const firstChunkPayload = isRecord(decodedFirstChunk.value.data)
            ? decodedFirstChunk.value.data
            : null;
          expect(toRequestId(firstChunkPayload?.request_id)).toBe(accepted.requestId);
        }
      } finally {
        agentSocket.disconnect();
        consumerSocket.disconnect();
      }
    });

    it("should clamp relay stream pull window using agent advertised capability", async () => {
      const consumerSocket = await connectConsumer(baseUrl, accessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
          extensions: {
            streamingResults: true,
            recommendedStreamPullWindowSize: 2,
            maxStreamPullWindowSize: 2,
          },
        });

        const startedPromise = waitForEvent<{ success: boolean; conversationId: string }>(
          consumerSocket,
          "relay:conversation.started",
        );
        consumerSocket.emit("relay:conversation.start", { agentId: testAgentId });
        const started = await startedPromise;
        expect(started.success).toBe(true);

        const acceptedPromise = waitForEvent<{ success: boolean; requestId?: string }>(
          consumerSocket,
          "relay:rpc.accepted",
        );
        const responsePromise = waitForEvent<unknown>(consumerSocket, "relay:rpc.response");

        let routedRequestId = "";
        let streamId = "";
        agentSocket.once("rpc:request", (rawPayload: unknown) => {
          const decoded = decodePayloadFrame(rawPayload);
          if (!decoded.ok || !isRecord(decoded.value.data)) {
            return;
          }

          const requestId = toRequestId(decoded.value.data.id);
          if (!requestId) {
            return;
          }
          routedRequestId = requestId;
          streamId = `stream-${requestId}`;

          agentSocket.emit(
            "rpc:response",
            encodePayloadFrame({
              jsonrpc: "2.0",
              id: requestId,
              result: {
                stream_id: streamId,
              },
            }),
          );
        });

        consumerSocket.emit("relay:rpc.request", {
          conversationId: started.conversationId,
          frame: encodePayloadFrame({
            jsonrpc: "2.0",
            id: "client-cap-window-1",
            method: "sql.execute",
            params: {
              sql: "SELECT 1",
            },
          }),
        });

        const [accepted] = await Promise.all([acceptedPromise, responsePromise]);
        expect(accepted.success).toBe(true);
        expect(accepted.requestId).toBeDefined();

        const pullResponsePromise = waitForEvent<{
          success: boolean;
          requestId?: string;
          streamId?: string;
          windowSize?: number;
        }>(consumerSocket, "relay:rpc.stream.pull_response");
        const agentPullPayloadPromise = waitForEvent<unknown>(agentSocket, "rpc:stream.pull");

        consumerSocket.emit("relay:rpc.stream.pull", {
          conversationId: started.conversationId,
          frame: encodePayloadFrame({
            request_id: accepted.requestId,
            window_size: 25,
          }),
        });

        const [pullResponse, rawAgentPull] = await Promise.all([
          pullResponsePromise,
          agentPullPayloadPromise,
        ]);
        expect(pullResponse.success).toBe(true);
        expect(pullResponse.requestId).toBe(accepted.requestId);
        expect(pullResponse.streamId).toBe(streamId);
        expect(pullResponse.windowSize).toBe(2);

        const decodedAgentPull = decodePayloadFrame(rawAgentPull);
        expect(decodedAgentPull.ok).toBe(true);
        const agentPullPayload =
          decodedAgentPull.ok && isRecord(decodedAgentPull.value.data)
            ? decodedAgentPull.value.data
            : null;
        expect(agentPullPayload).not.toBeNull();
        expect(toRequestId(agentPullPayload?.request_id)).toBe(routedRequestId);
        expect(agentPullPayload?.window_size).toBe(2);
      } finally {
        agentSocket.disconnect();
        consumerSocket.disconnect();
      }
    });

    it("should abort relay stream explicitly when backpressure buffer overflows", async () => {
      const consumerSocket = await connectConsumer(baseUrl, accessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
          extensions: {
            streamingResults: true,
          },
        });

        const startedPromise = waitForEvent<{ success: boolean; conversationId: string }>(
          consumerSocket,
          "relay:conversation.started",
        );
        consumerSocket.emit("relay:conversation.start", { agentId: testAgentId });
        const started = await startedPromise;
        expect(started.success).toBe(true);

        const acceptedPromise = waitForEvent<{ success: boolean; requestId?: string }>(
          consumerSocket,
          "relay:rpc.accepted",
        );
        const responsePromise = waitForEvent<unknown>(consumerSocket, "relay:rpc.response");
        const completePromise = waitForEvent<unknown>(consumerSocket, "relay:rpc.complete", 8_000);

        agentSocket.once("rpc:request", (rawPayload: unknown) => {
          const decoded = decodePayloadFrame(rawPayload);
          if (!decoded.ok || !isRecord(decoded.value.data)) {
            return;
          }

          const requestId = toRequestId(decoded.value.data.id);
          if (!requestId) {
            return;
          }
          const streamId = `stream-overflow-${requestId}`;

          agentSocket.emit(
            "rpc:response",
            encodePayloadFrame({
              jsonrpc: "2.0",
              id: requestId,
              result: { stream_id: streamId },
            }),
          );

          for (let index = 0; index <= env.socketRelayMaxBufferedChunksPerRequest; index += 1) {
            agentSocket.emit(
              "rpc:chunk",
              encodePayloadFrame({
                stream_id: streamId,
                request_id: requestId,
                chunk_index: index,
                rows: [{ id: index }],
              }),
            );
          }
        });

        consumerSocket.emit("relay:rpc.request", {
          conversationId: started.conversationId,
          frame: encodePayloadFrame({
            jsonrpc: "2.0",
            id: "client-backpressure-abort-1",
            method: "sql.execute",
            params: {
              sql: "SELECT 1",
            },
          }),
        });

        const [accepted] = await Promise.all([acceptedPromise, responsePromise]);
        expect(accepted.success).toBe(true);

        const rawComplete = await completePromise;
        const decodedComplete = decodePayloadFrame(rawComplete);
        expect(decodedComplete.ok).toBe(true);
        const completePayload =
          decodedComplete.ok && isRecord(decodedComplete.value.data)
            ? decodedComplete.value.data
            : null;
        expect(completePayload).not.toBeNull();
        expect(toRequestId(completePayload?.request_id)).toBe(accepted.requestId);
        expect(completePayload?.terminal_status).toBe("aborted");
      } finally {
        agentSocket.disconnect();
        consumerSocket.disconnect();
      }
    });

    it("should fail fast relay stream when agent sends invalid rpc:chunk frame", async () => {
      const consumerSocket = await connectConsumer(baseUrl, accessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
          extensions: {
            streamingResults: true,
          },
        });

        const startedPromise = waitForEvent<{ success: boolean; conversationId: string }>(
          consumerSocket,
          "relay:conversation.started",
        );
        consumerSocket.emit("relay:conversation.start", { agentId: testAgentId });
        const started = await startedPromise;
        expect(started.success).toBe(true);

        const acceptedPromise = waitForEvent<{ success: boolean; requestId?: string }>(
          consumerSocket,
          "relay:rpc.accepted",
        );
        const responsePromise = waitForEvent<unknown>(consumerSocket, "relay:rpc.response");
        const completePromise = waitForEvent<unknown>(consumerSocket, "relay:rpc.complete", 8_000);

        agentSocket.once("rpc:request", (rawPayload: unknown) => {
          const decoded = decodePayloadFrame(rawPayload);
          if (!decoded.ok || !isRecord(decoded.value.data)) {
            return;
          }

          const requestId = toRequestId(decoded.value.data.id);
          if (!requestId) {
            return;
          }
          const streamId = `stream-invalid-${requestId}`;

          agentSocket.emit(
            "rpc:response",
            encodePayloadFrame({
              jsonrpc: "2.0",
              id: requestId,
              result: { stream_id: streamId },
            }),
          );

          agentSocket.emit("rpc:chunk", {
            schemaVersion: "1.0",
            enc: "json",
            cmp: "none",
            contentType: "application/json",
            originalSize: 1,
            compressedSize: 1,
            payload: Buffer.from("{"),
            requestId,
          });
        });

        consumerSocket.emit("relay:rpc.request", {
          conversationId: started.conversationId,
          frame: encodePayloadFrame({
            jsonrpc: "2.0",
            id: "client-invalid-stream-frame-1",
            method: "sql.execute",
            params: {
              sql: "SELECT 1",
            },
          }),
        });

        const [accepted] = await Promise.all([acceptedPromise, responsePromise]);
        expect(accepted.success).toBe(true);

        const rawComplete = await completePromise;
        const decodedComplete = decodePayloadFrame(rawComplete);
        expect(decodedComplete.ok).toBe(true);
        const completePayload =
          decodedComplete.ok && isRecord(decodedComplete.value.data)
            ? decodedComplete.value.data
            : null;
        expect(completePayload).not.toBeNull();
        expect(toRequestId(completePayload?.request_id)).toBe(accepted.requestId);
        expect(completePayload?.terminal_status).toBe("error");
      } finally {
        agentSocket.disconnect();
        consumerSocket.disconnect();
      }
    });

    it("should enforce relay conversation start rate limit per consumer", async () => {
      if (env.socketRelayRateLimitMaxConversationStarts <= 0) {
        return;
      }

      const consumerSocket = await connectConsumer(baseUrl, accessToken);
      const agentSocket = await connectAgent(baseUrl, agentAccessToken);

      try {
        await registerAgentAndWaitReady(agentSocket, {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
          extensions: {
            streamingResults: true,
          },
        });

        const rateLimitedPromise = new Promise<{
          success: false;
          error: { code?: string; statusCode?: number };
        }>((resolve, reject) => {
          const timeout = setTimeout(() => {
            consumerSocket.off("relay:conversation.started", onStarted);
            reject(new Error("Timed out waiting for relay conversation rate limit"));
          }, 8_000);

          const onStarted = (payload: {
            success: boolean;
            error?: { code?: string; statusCode?: number };
          }): void => {
            if (payload.success === false && payload.error?.code === "RATE_LIMITED") {
              clearTimeout(timeout);
              consumerSocket.off("relay:conversation.started", onStarted);
              resolve(payload as { success: false; error: { code?: string; statusCode?: number } });
            }
          };

          consumerSocket.on("relay:conversation.started", onStarted);
        });

        const attempts = env.socketRelayRateLimitMaxConversationStarts + 3;
        for (let i = 0; i < attempts; i += 1) {
          consumerSocket.emit("relay:conversation.start", { agentId: testAgentId });
        }

        const rejected = await rateLimitedPromise;
        expect(rejected.error.code).toBe("RATE_LIMITED");
        expect(rejected.error.statusCode).toBe(429);
      } finally {
        agentSocket.disconnect();
        consumerSocket.disconnect();
      }
    });
  });

  describe("/agents namespace", () => {
    it("should have joined agent:principal room when connection:ready fires", async () => {
      expect(agentsNamespace).not.toBeNull();
      const nsp = agentsNamespace!;

      const socket = ioClient(`${baseUrl}/agents`, {
        auth: { token: agentAccessToken },
        transports: ["websocket"],
      });

      try {
        await new Promise<void>((resolve, reject) => {
          socket.on("connection:ready", (rawPayload: unknown) => {
            void (async (): Promise<void> => {
              try {
                const decoded = decodePayloadFrame(rawPayload);
                if (!decoded.ok) {
                  reject(new Error(`Failed to decode connection:ready: ${decoded.error.message}`));
                  return;
                }
                const data = decoded.value.data;
                if (!isRecord(data) || !isRecord(data.user) || typeof data.user.sub !== "string") {
                  reject(new Error("connection:ready missing user.sub"));
                  return;
                }
                const userSub = data.user.sub;
                const sockets = await nsp.in(`agent:principal:${userSub}`).fetchSockets();
                if (!sockets.some((remote) => remote.id === socket.id)) {
                  reject(
                    new Error(
                      `Socket ${socket.id} not in agent:principal:${userSub} when connection:ready was received`,
                    ),
                  );
                  return;
                }
                resolve();
              } catch (error: unknown) {
                reject(error instanceof Error ? error : new Error(String(error)));
              }
            })();
          });
          socket.on("connect_error", (err) => {
            reject(err);
          });
        });
        expect(socket.connected).toBe(true);
      } finally {
        socket.disconnect();
      }
    });

    it("should create catalog row, sync profile and lastLoginUserId on first agent connect", async () => {
      const freshAgentId = randomUUID();
      const freshAgentLoginRes = await request(baseUrl).post("/api/v1/auth/agent-login").send({
        email: ownerEmail,
        password: "SocketTest1",
        agentId: freshAgentId,
      });
      expect(freshAgentLoginRes.status).toBe(200);

      const agentSocket = await connectAgent(
        baseUrl,
        freshAgentLoginRes.body.accessToken as string,
      );
      try {
        const syncHandled = new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error("Timed out waiting for profile sync RPC")),
            6_000,
          );
          agentSocket.on("rpc:request", (rawPayload: unknown) => {
            const decoded = decodePayloadFrame(rawPayload);
            if (!decoded.ok || !isRecord(decoded.value.data)) {
              clearTimeout(timeout);
              reject(new Error("Invalid sync rpc:request payload"));
              return;
            }
            if (decoded.value.data.method !== "agent.getProfile") {
              return;
            }

            const rpcId = toRequestId(decoded.value.data.id);
            if (!rpcId) {
              clearTimeout(timeout);
              reject(new Error("Expected JSON-RPC id on agent.getProfile"));
              return;
            }

            agentSocket.emit(
              "rpc:response",
              encodePayloadFrame({
                jsonrpc: "2.0",
                id: rpcId,
                result: {
                  agent_id: freshAgentId,
                  profile: {
                    name: "Socket Synced Agent",
                    trade_name: "Socket Store",
                    document: "11222333000181",
                    document_type: "cnpj",
                    mobile: "11999999999",
                    email: "socket-sync@plug.local",
                    address: {
                      street: "Rua Socket",
                      number: "10",
                      district: "Centro",
                      postal_code: "01001000",
                      city: "Sao Paulo",
                      state: "SP",
                    },
                    notes: "profile synced",
                  },
                  updated_at: new Date().toISOString(),
                },
              }),
            );

            clearTimeout(timeout);
            resolve();
          });
        });

        await registerAgentAndWaitReady(
          agentSocket,
          {
            protocols: ["jsonrpc-v2"],
            encodings: ["json"],
            compressions: ["none"],
          },
          freshAgentId,
        );
        await syncHandled;
        await new Promise((resolve) => setTimeout(resolve, 200));

        const catalogRes = await request(baseUrl)
          .get(`/api/v1/agents/catalog/${freshAgentId}`)
          .set("Authorization", `Bearer ${accessToken}`);
        expect(catalogRes.status).toBe(200);
        expect(catalogRes.body.agent.agentId).toBe(freshAgentId);
        expect(catalogRes.body.agent.tradeName).toBe("Socket Store");
        expect(catalogRes.body.agent.document).toBe("11222333000181");
        expect(catalogRes.body.agent.lastLoginUserId).toBeDefined();
      } finally {
        agentSocket.disconnect();
      }
    });

    it("should sync register snapshot without emitting agent.getProfile RPC", async () => {
      const snapshotAgentId = randomUUID();
      const snapshotLoginRes = await request(baseUrl).post("/api/v1/auth/agent-login").send({
        email: ownerEmail,
        password: "SocketTest1",
        agentId: snapshotAgentId,
      });
      expect(snapshotLoginRes.status).toBe(200);
      const validDocument = nextValidTestCnpj();

      const agentSocket = await connectAgent(baseUrl, snapshotLoginRes.body.accessToken as string);
      try {
        const profileRpcRequests: unknown[] = [];
        agentSocket.on("rpc:request", (rawPayload: unknown) => {
          const decoded = decodePayloadFrame(rawPayload);
          if (
            decoded.ok &&
            isRecord(decoded.value.data) &&
            decoded.value.data.method === "agent.getProfile"
          ) {
            profileRpcRequests.push(decoded.value.data);
          }
        });

        const capabilitiesPromise = waitForEvent<unknown>(agentSocket, "agent:capabilities");
        agentSocket.emit(
          "agent:register",
          encodePayloadFrame({
            agentId: snapshotAgentId,
            capabilities: {
              protocols: ["jsonrpc-v2"],
              encodings: ["json"],
              compressions: ["none"],
            },
            profile: {
              name: "Register Snapshot Agent",
              trade_name: "Snapshot Store",
              document: validDocument,
              document_type: "cnpj",
              mobile: "11977776666",
              email: "snapshot-agent@plug.local",
            },
            profile_version: 3,
            profile_updated_at: "2026-05-12T10:30:00.000Z",
            timestamp: new Date().toISOString(),
          }),
        );
        await capabilitiesPromise;
        // Default profile sync delay is 1200ms; allow headroom under parallel Vitest workers + DB load.
        await new Promise((resolve) => setTimeout(resolve, 2_200));

        expect(profileRpcRequests).toHaveLength(0);
        const catalogRes = await request(baseUrl)
          .get(`/api/v1/agents/catalog/${snapshotAgentId}`)
          .set("Authorization", `Bearer ${accessToken}`);
        expect(catalogRes.status).toBe(200);
        expect(catalogRes.body.agent.name).toBe("Register Snapshot Agent");
        expect(catalogRes.body.agent.tradeName).toBe("Snapshot Store");
        expect(catalogRes.body.agent.profileVersion).toBe(3);
        expect(catalogRes.body.agent.profileUpdatedAt).toBe("2026-05-12T10:30:00.000Z");
      } finally {
        agentSocket.disconnect();
      }
    });

    it("should refresh an existing catalog agent from agent.getProfile on register", async () => {
      const existingAgentId = randomUUID();
      await seedAgent({
        agentId: existingAgentId,
        name: "Stale Catalog Agent",
        tradeName: "Stale Trade",
        cnpjCpf: `stale-${existingAgentId.slice(0, 8)}`,
        mobile: "11000000000",
        email: "stale-agent@plug.local",
        notes: "stale profile",
        address: {
          city: "Old City",
          state: "RJ",
        },
      });

      const loginRes = await request(baseUrl).post("/api/v1/auth/agent-login").send({
        email: ownerEmail,
        password: "SocketTest1",
        agentId: existingAgentId,
      });
      expect(loginRes.status).toBe(200);

      const agentSocket = await connectAgent(baseUrl, loginRes.body.accessToken as string);
      try {
        const syncHandled = new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error("Timed out waiting for existing profile sync RPC")),
            6_000,
          );
          agentSocket.on("rpc:request", (rawPayload: unknown) => {
            const decoded = decodePayloadFrame(rawPayload);
            if (!decoded.ok || !isRecord(decoded.value.data)) {
              clearTimeout(timeout);
              reject(new Error("Invalid existing sync rpc:request payload"));
              return;
            }
            if (decoded.value.data.method !== "agent.getProfile") {
              return;
            }

            const rpcId = toRequestId(decoded.value.data.id);
            if (!rpcId) {
              clearTimeout(timeout);
              reject(new Error("Expected JSON-RPC id on existing agent.getProfile"));
              return;
            }

            agentSocket.emit(
              "rpc:response",
              encodePayloadFrame({
                jsonrpc: "2.0",
                id: rpcId,
                result: {
                  agent_id: existingAgentId,
                  profile: {
                    name: "Fresh Catalog Agent",
                    trade_name: "Fresh Trade",
                    document: "99887766000105",
                    document_type: "cnpj",
                    mobile: "11988887777",
                    email: "fresh-agent@plug.local",
                    address: {
                      city: "Curitiba",
                      state: "PR",
                    },
                    notes: "fresh profile",
                  },
                  updated_at: new Date().toISOString(),
                },
              }),
            );

            clearTimeout(timeout);
            resolve();
          });
        });

        await registerAgentAndWaitReady(
          agentSocket,
          {
            protocols: ["jsonrpc-v2"],
            encodings: ["json"],
            compressions: ["none"],
          },
          existingAgentId,
        );
        await syncHandled;
        await new Promise((resolve) => setTimeout(resolve, 200));

        const catalogRes = await request(baseUrl)
          .get(`/api/v1/agents/catalog/${existingAgentId}`)
          .set("Authorization", `Bearer ${accessToken}`);
        expect(catalogRes.status).toBe(200);
        expect(catalogRes.body.agent.agentId).toBe(existingAgentId);
        expect(catalogRes.body.agent.name).toBe("Fresh Catalog Agent");
        expect(catalogRes.body.agent.tradeName).toBe("Fresh Trade");
        expect(catalogRes.body.agent.document).toBe("99887766000105");
        expect(catalogRes.body.agent.mobile).toBe("11988887777");
        expect(catalogRes.body.agent.email).toBe("fresh-agent@plug.local");
        expect(catalogRes.body.agent.address?.city).toBe("Curitiba");
        expect(catalogRes.body.agent.address?.state).toBe("PR");
        expect(catalogRes.body.agent.notes).toBe("fresh profile");
        expect(catalogRes.body.agent.lastLoginUserId).toBeDefined();
        expect(catalogRes.body.agent.profileUpdatedAt).toEqual(expect.any(String));
      } finally {
        agentSocket.disconnect();
      }
    });

    it("should not retry profile sync after disconnecting during agent.getProfile", async () => {
      const disconnectAgentId = randomUUID();
      const loginRes = await request(baseUrl).post("/api/v1/auth/agent-login").send({
        email: ownerEmail,
        password: "SocketTest1",
        agentId: disconnectAgentId,
      });
      expect(loginRes.status).toBe(200);

      const fallbackBefore = agentProfileReliabilityMetrics.profileSyncFallbackRpcTotal;
      const staleBefore = agentProfileReliabilityMetrics.profileSyncSkippedStaleSessionTotal;
      const agentSocket = await connectAgent(baseUrl, loginRes.body.accessToken as string);
      let profileRpcRequests = 0;

      try {
        const firstProfileRequest = new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error("Timed out waiting for disconnect profile sync RPC")),
            6_000,
          );
          agentSocket.on("rpc:request", (rawPayload: unknown) => {
            const decoded = decodePayloadFrame(rawPayload);
            if (!decoded.ok || !isRecord(decoded.value.data)) {
              clearTimeout(timeout);
              reject(new Error("Invalid disconnect sync rpc:request payload"));
              return;
            }
            if (decoded.value.data.method !== "agent.getProfile") {
              return;
            }

            profileRpcRequests += 1;
            clearTimeout(timeout);
            agentSocket.disconnect();
            resolve();
          });
        });

        await registerAgentAndWaitReady(
          agentSocket,
          {
            protocols: ["jsonrpc-v2"],
            encodings: ["json"],
            compressions: ["none"],
          },
          disconnectAgentId,
        );
        await firstProfileRequest;
        await new Promise((resolve) => setTimeout(resolve, 1_700));

        expect(profileRpcRequests).toBe(1);
        expect(agentProfileReliabilityMetrics.profileSyncFallbackRpcTotal).toBe(fallbackBefore + 1);
        expect(agentProfileReliabilityMetrics.profileSyncSkippedStaleSessionTotal).toBeGreaterThan(
          staleBefore,
        );
      } finally {
        agentSocket.disconnect();
      }
    });

    it("should keep ownership idempotent when agent:register repeats for the same user", async () => {
      const ownedAgentId = randomUUID();
      await seedAgent({
        agentId: ownedAgentId,
        name: "Already Owned Agent",
        cnpjCpf: `owned-${ownedAgentId.slice(0, 8)}`,
      });
      await seedAgentBinding(ownerUserId, ownedAgentId);

      const loginRes = await request(baseUrl).post("/api/v1/auth/agent-login").send({
        email: ownerEmail,
        password: "SocketTest1",
        agentId: ownedAgentId,
      });
      expect(loginRes.status).toBe(200);

      const agentSocket = await connectAgent(baseUrl, loginRes.body.accessToken as string);
      try {
        const syncHandled = new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error("Timed out waiting for idempotent profile sync RPC")),
            6_000,
          );
          agentSocket.on("rpc:request", (rawPayload: unknown) => {
            const decoded = decodePayloadFrame(rawPayload);
            if (!decoded.ok || !isRecord(decoded.value.data)) {
              clearTimeout(timeout);
              reject(new Error("Invalid idempotent sync rpc:request payload"));
              return;
            }
            if (decoded.value.data.method !== "agent.getProfile") {
              return;
            }

            const rpcId = toRequestId(decoded.value.data.id);
            if (!rpcId) {
              clearTimeout(timeout);
              reject(new Error("Expected JSON-RPC id on idempotent agent.getProfile"));
              return;
            }

            agentSocket.emit(
              "rpc:response",
              encodePayloadFrame({
                jsonrpc: "2.0",
                id: rpcId,
                result: {
                  agent_id: ownedAgentId,
                  profile: {
                    name: "Already Owned Agent",
                    trade_name: "Idempotent Sync",
                  },
                  updated_at: new Date().toISOString(),
                },
              }),
            );

            clearTimeout(timeout);
            resolve();
          });
        });

        await registerAgentAndWaitReady(
          agentSocket,
          {
            protocols: ["jsonrpc-v2"],
            encodings: ["json"],
            compressions: ["none"],
          },
          ownedAgentId,
        );
        await syncHandled;
        await new Promise((resolve) => setTimeout(resolve, 200));

        await expect(repositories.agentIdentity.findOwnerUserId(ownedAgentId)).resolves.toBe(
          ownerUserId,
        );

        const meList = await request(baseUrl)
          .get("/api/v1/me/agents")
          .set("Authorization", `Bearer ${accessToken}`);
        expect(meList.status).toBe(200);
        expect(
          (meList.body.agents as Array<{ agentId: string; tradeName?: string | null }>).some(
            (agent) => agent.agentId === ownedAgentId && agent.tradeName === "Idempotent Sync",
          ),
        ).toBe(true);
      } finally {
        agentSocket.disconnect();
      }
    });

    it("should reject agent:register when ownership changes after agent-login", async () => {
      const racedAgentId = randomUUID();
      await seedAgent({
        agentId: racedAgentId,
        name: "Race Agent",
        cnpjCpf: `race-${racedAgentId.slice(0, 8)}`,
      });

      const loginRes = await request(baseUrl).post("/api/v1/auth/agent-login").send({
        email: ownerEmail,
        password: "SocketTest1",
        agentId: racedAgentId,
      });
      expect(loginRes.status).toBe(200);

      const otherUser = await createUserAccessToken(baseUrl);
      await seedAgentBinding(otherUser.userId, racedAgentId);

      const agentSocket = await connectAgent(baseUrl, loginRes.body.accessToken as string);
      try {
        // Aligned with `socket_communication_standard.md` (Mapa rapido de eventos):
        // ownership rejections are surfaced through the dedicated
        // `agent:register_error` event (plain JSON, NOT a PayloadFrame) with
        // `reason: "unauthorized"` so the agent reconnects instead of retrying.
        const registerErrorPromise = waitForEvent<{
          code?: number;
          reason?: string;
          message?: string;
        }>(agentSocket, "agent:register_error");

        agentSocket.emit(
          "agent:register",
          encodePayloadFrame({
            agentId: racedAgentId,
            capabilities: {
              protocols: ["jsonrpc-v2"],
              encodings: ["json"],
              compressions: ["none"],
            },
            timestamp: new Date().toISOString(),
          }),
        );

        const registerError = await registerErrorPromise;
        expect(registerError.code).toBe(-32002);
        expect(registerError.reason).toBe("unauthorized");
        expect(String(registerError.message)).toContain("already linked");
        await expect(repositories.agentIdentity.findOwnerUserId(racedAgentId)).resolves.toBe(
          otherUser.userId,
        );
      } finally {
        agentSocket.disconnect();
      }
    });

    it("should defer profile sync until agent:ready when protocolReadyAck is explicit", async () => {
      const explicitReadyAgentId = randomUUID();
      const explicitReadyLoginRes = await request(baseUrl).post("/api/v1/auth/agent-login").send({
        email: ownerEmail,
        password: "SocketTest1",
        agentId: explicitReadyAgentId,
      });
      expect(explicitReadyLoginRes.status).toBe(200);

      const agentSocket = await connectAgent(
        baseUrl,
        explicitReadyLoginRes.body.accessToken as string,
      );
      try {
        let profileRequestBeforeReady = false;
        let readySent = false;
        const profileSyncHandled = new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error("Timed out waiting for deferred profile sync RPC")),
            8_000,
          );
          agentSocket.on("rpc:request", (rawPayload: unknown) => {
            const decoded = decodePayloadFrame(rawPayload);
            if (!decoded.ok || !isRecord(decoded.value.data)) {
              clearTimeout(timeout);
              reject(new Error("Invalid deferred sync rpc:request payload"));
              return;
            }
            if (decoded.value.data.method !== "agent.getProfile") {
              return;
            }
            if (!readySent) {
              profileRequestBeforeReady = true;
            }

            const rpcId = toRequestId(decoded.value.data.id);
            if (!rpcId) {
              clearTimeout(timeout);
              reject(new Error("Expected JSON-RPC id on deferred agent.getProfile"));
              return;
            }

            agentSocket.emit(
              "rpc:response",
              encodePayloadFrame({
                jsonrpc: "2.0",
                id: rpcId,
                result: {
                  agent_id: explicitReadyAgentId,
                  profile: {
                    name: "Deferred Sync Agent",
                  },
                  updated_at: new Date().toISOString(),
                },
              }),
            );
            clearTimeout(timeout);
            resolve();
          });
        });

        const capabilitiesPromise = waitForEvent<unknown>(agentSocket, "agent:capabilities");
        agentSocket.emit(
          "agent:register",
          encodePayloadFrame({
            agentId: explicitReadyAgentId,
            capabilities: {
              protocols: ["jsonrpc-v2"],
              encodings: ["json"],
              compressions: ["none"],
              extensions: {
                protocolReadyAck: true,
              },
            },
            timestamp: new Date().toISOString(),
          }),
        );
        await capabilitiesPromise;
        await new Promise((resolve) =>
          setTimeout(resolve, env.socketAgentProtocolReadyGraceMs + 1_500),
        );
        expect(profileRequestBeforeReady).toBe(false);

        readySent = true;
        agentSocket.emit(
          "agent:ready",
          encodePayloadFrame({
            agent_id: explicitReadyAgentId,
            protocol: "jsonrpc-v2",
            timestamp: new Date().toISOString(),
          }),
        );
        await profileSyncHandled;
      } finally {
        agentSocket.disconnect();
      }
    });

    it("should reject user token (role user) from /agents", async () => {
      await expect(
        new Promise<void>((resolve, reject) => {
          const socket = ioClient(`${baseUrl}/agents`, {
            auth: { token: accessToken },
            transports: ["websocket"],
          });
          socket.on("connect_error", () => {
            socket.disconnect();
            resolve();
          });
          socket.on("connection:ready", () => {
            socket.disconnect();
            reject(new Error("Expected connection to be rejected for user role in /agents"));
          });
        }),
      ).resolves.toBeUndefined();
    });
  });
});
