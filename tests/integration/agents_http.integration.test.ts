import { randomUUID } from "node:crypto";
import { Agent, request as httpRequest } from "node:http";

import request from "supertest";
import { io as ioClient } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestServer } from "../helpers/test_server";
import { approveClientRegistrationByToken } from "./helpers/approve_client_registration";
import { approveRegistrationByToken } from "./helpers/approve_registration";
import { seedAgent, seedAgentBinding } from "./helpers/seed_agent";
import { env } from "../../src/shared/config/env";
import { decodePayloadFrame, encodePayloadFrame } from "../../src/shared/utils/payload_frame";
import { isRecord, toRequestId } from "../../src/shared/utils/rpc_types";
import { getTestRepositoryAccess } from "../../src/shared/di/container";
import { User } from "../../src/domain/entities/user.entity";

const repositories = getTestRepositoryAccess();

/** High concurrency for overload burst test — default Agent maxSockets would serialize HTTP. */
const restBridgeOverloadHttpAgent = new Agent({
  keepAlive: true,
  maxSockets: 4096,
  maxTotalSockets: 4096,
});

/** Budget for `rpc:request` → `rpc:response` + HTTP completion (CI runners are slower). */
const agentsHttpRpcWaitMs = process.env.CI ? 25_000 : 8_000;

const createAdminAccessToken = async (baseUrl: string): Promise<string> => {
  const unique = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const email = `agents-http-admin-${unique}@test.com`;
  const password = "AgentsHttpAdmin1";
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
  const loginRes = await request(baseUrl).post("/api/v1/auth/login").send({ email, password });
  expect(loginRes.status).toBe(200);
  return loginRes.body.accessToken as string;
};

const waitForEvent = <T>(
  socket: ReturnType<typeof ioClient>,
  eventName: string,
  timeoutMs = 5_000,
): Promise<T> => {
  return new Promise<T>((resolve, reject) => {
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
};

const waitForRpcRequestId = (
  socket: ReturnType<typeof ioClient>,
  targetRequestId: string,
  options: {
    readonly label: string;
    readonly timeoutMs?: number;
    readonly onMatch?: (data: Record<string, unknown>) => void;
  },
): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off("rpc:request", onRpcRequest);
      reject(new Error(`Timed out waiting for ${options.label} rpc:request ${targetRequestId}`));
    }, options.timeoutMs ?? agentsHttpRpcWaitMs);

    const fail = (error: Error): void => {
      clearTimeout(timeout);
      socket.off("rpc:request", onRpcRequest);
      reject(error);
    };

    const onRpcRequest = (rawPayload: unknown): void => {
      const decoded = decodePayloadFrame(rawPayload);
      if (!decoded.ok || !isRecord(decoded.value.data)) {
        return;
      }

      const requestId = toRequestId(decoded.value.data.id);
      if (requestId !== targetRequestId) {
        return;
      }

      try {
        options.onMatch?.(decoded.value.data);
      } catch (error: unknown) {
        fail(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      clearTimeout(timeout);
      socket.off("rpc:request", onRpcRequest);
      resolve();
    };

    socket.on("rpc:request", onRpcRequest);
  });

const registerApprovedClient = async (
  baseUrl: string,
  ownerEmail: string,
): Promise<{ clientId: string; accessToken: string }> => {
  const unique = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const clientEmail = `agents-http-client-${unique}@test.com`;
  const password = "ClientAgentsHttp1";

  const registerRes = await request(baseUrl).post("/api/v1/client-auth/register").send({
    ownerEmail,
    email: clientEmail,
    password,
    name: "HTTP",
    lastName: "Client",
  });
  expect(registerRes.status).toBe(201);
  await approveClientRegistrationByToken(baseUrl, registerRes.body.approvalToken as string);

  const loginRes = await request(baseUrl).post("/api/v1/client-auth/login").send({
    email: clientEmail,
    password,
  });
  expect(loginRes.status).toBe(200);

  return {
    clientId: registerRes.body.client.id as string,
    accessToken: loginRes.body.accessToken as string,
  };
};

const emitAgentReady = (socket: ReturnType<typeof ioClient>, agentId: string): void => {
  socket.emit(
    "agent:ready",
    encodePayloadFrame({
      agent_id: agentId,
      timestamp: new Date().toISOString(),
      protocol: "plug-jsonrpc-profile/2.11",
    }),
  );
};

describe("Agents HTTP bridge", () => {
  const testAgentId = "38f677f9-7420-4f9e-a84c-9694f1234f0b";
  const email = `agents-http-${Date.now()}@test.com`;
  const password = "AgentsHttp1";

  let server: Awaited<ReturnType<typeof createTestServer>>;
  let baseUrl = "";
  let accessToken = "";
  let agentAccessToken = "";
  let mainUserId = "";
  let agentSocket: ReturnType<typeof ioClient> | null = null;

  beforeAll(async () => {
    server = await createTestServer();
    baseUrl = server.getUrl();

    const registerResponse = await request(baseUrl).post("/api/v1/auth/register").send({
      email,
      password,
    });
    expect(registerResponse.status).toBe(201);
    await approveRegistrationByToken(baseUrl, registerResponse.body.approvalToken as string);

    const userLoginResponse = await request(baseUrl)
      .post("/api/v1/auth/login")
      .send({ email, password });
    expect(userLoginResponse.status).toBe(200);
    accessToken = userLoginResponse.body.accessToken as string;

    mainUserId = registerResponse.body.user.id as string;
    await seedAgent({
      agentId: testAgentId,
      name: "HTTP Test Agent",
      cnpjCpf: `http-test-${mainUserId.slice(0, 8)}`,
    });
    await seedAgentBinding(mainUserId, testAgentId);

    const agentLoginResponse = await request(baseUrl).post("/api/v1/auth/agent-login").send({
      email,
      password,
      agentId: testAgentId,
    });
    expect(agentLoginResponse.status).toBe(200);
    agentAccessToken = agentLoginResponse.body.accessToken as string;

    agentSocket = ioClient(`${baseUrl}/agents`, {
      auth: { token: agentAccessToken },
      transports: ["websocket"],
    });

    await waitForEvent<unknown>(agentSocket, "connection:ready").then((rawPayload) => {
      const decoded = decodePayloadFrame(rawPayload);
      if (!decoded.ok) {
        throw new Error(`Failed to decode connection:ready: ${decoded.error.message}`);
      }
    });
    const capabilitiesPromise = waitForEvent<unknown>(agentSocket, "agent:capabilities");
    agentSocket.emit(
      "agent:register",
      encodePayloadFrame({
        agentId: testAgentId,
        capabilities: {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        },
      }),
    );
    await capabilitiesPromise;
    if (env.socketAgentProtocolReadyGraceMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, env.socketAgentProtocolReadyGraceMs));
    }
  });

  afterAll(async () => {
    agentSocket?.disconnect();
    await server.close();
  });

  it("should require auth for GET /api/v1/agents", async () => {
    const response = await request(baseUrl).get("/api/v1/agents");
    expect(response.status).toBe(401);
  });

  it("should allow client principals to dispatch commands only with approved access", async () => {
    const approvedClient = await registerApprovedClient(baseUrl, email);
    await repositories.clientAgentAccess.addAccess(approvedClient.clientId, testAgentId);

    const onRpcRequest = (rawPayload: unknown): void => {
      const decoded = decodePayloadFrame(rawPayload);
      if (!decoded.ok || !isRecord(decoded.value.data)) {
        return;
      }

      const requestId = toRequestId(decoded.value.data.id);
      if (!requestId || !requestId.startsWith("client-http-")) {
        return;
      }

      agentSocket?.emit(
        "rpc:response",
        encodePayloadFrame({
          jsonrpc: "2.0",
          id: requestId,
          result: { ok: true, principal: "client" },
        }),
      );
    };
    agentSocket?.on("rpc:request", onRpcRequest);

    try {
      const okResponse = await request(baseUrl)
        .post("/api/v1/agents/commands")
        .set("Authorization", `Bearer ${approvedClient.accessToken}`)
        .send({
          agentId: testAgentId,
          command: {
            jsonrpc: "2.0",
            id: `client-http-${Date.now()}`,
            method: "sql.execute",
            params: { sql: "select 1" },
          },
        });
      expect(okResponse.status).toBe(200);
      expect(okResponse.body.response?.type).toBe("single");
      expect(okResponse.body.response?.success).toBe(true);
      expect(okResponse.body.response?.item?.result).toEqual({ ok: true, principal: "client" });
    } finally {
      agentSocket?.off("rpc:request", onRpcRequest);
    }

    const unapprovedClient = await registerApprovedClient(baseUrl, email);
    const forbiddenResponse = await request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${unapprovedClient.accessToken}`)
      .send({
        agentId: testAgentId,
        command: {
          jsonrpc: "2.0",
          id: `client-http-forbidden-${Date.now()}`,
          method: "sql.execute",
          params: { sql: "select 1" },
        },
      });
    expect(forbiddenResponse.status).toBe(403);
    expect(forbiddenResponse.body.code).toBe("AGENT_ACCESS_DENIED");
  });

  it("should return replay_detected for repeated REST command id without a second dispatch", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    const rpcId = `rest-replay-${randomUUID()}`;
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
      agentSocket?.emit(
        "rpc:response",
        encodePayloadFrame({
          jsonrpc: "2.0",
          id: requestId,
          result: { ok: true, dispatchCount },
        }),
      );
    };
    agentSocket.on("rpc:request", onRpcRequest);

    try {
      const body = {
        agentId: testAgentId,
        command: {
          jsonrpc: "2.0",
          id: rpcId,
          method: "sql.execute",
          params: { sql: "SELECT 1" },
        },
      };

      const first = await request(baseUrl)
        .post("/api/v1/agents/commands")
        .set("Authorization", `Bearer ${accessToken}`)
        .send(body);
      expect(first.status).toBe(200);
      expect(first.body.response?.success).toBe(true);
      expect(first.body.response?.item?.result).toEqual({ ok: true, dispatchCount: 1 });
      expect(dispatchCount).toBe(1);

      const second = await request(baseUrl)
        .post("/api/v1/agents/commands")
        .set("Authorization", `Bearer ${accessToken}`)
        .send(body);
      expect(second.status).toBe(200);
      expect(second.body.response?.type).toBe("single");
      expect(second.body.response?.success).toBe(false);
      expect(second.body.response?.item?.error?.code).toBe(-32014);
      expect(second.body.response?.item?.error?.data?.reason).toBe("replay_detected");
      expect(dispatchCount).toBe(1);
    } finally {
      agentSocket.off("rpc:request", onRpcRequest);
    }
  });

  it("should return agent_offline before first registration and deny the next request after revocation", async () => {
    const client = await registerApprovedClient(baseUrl, email);
    const { agentId } = await seedAgent({ name: "Offline before first registration" });
    await seedAgentBinding(mainUserId, agentId);
    await repositories.clientAgentAccess.addAccess(client.clientId, agentId);
    const send = (command: unknown): request.Test =>
      request(baseUrl)
        .post("/api/v1/agents/commands")
        .set("Authorization", `Bearer ${client.accessToken}`)
        .send({ agentId, command });
    const health = { method: "agent.getHealth", id: "first-offline" };
    const first = await send(health);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      requestId: health.id,
      response: {
        success: false,
        item: { id: health.id, error: { code: -32000, message: "agent_offline" } },
      },
    });
    const batch = await send([health, { method: "rpc.discover", id: 42 }]);
    expect(batch.status).toBe(200);
    expect(batch.body.response).toMatchObject({
      type: "batch",
      success: false,
      items: [health.id, 42].map((id) => ({ id, error: { code: -32000 } })),
    });
    const notification = await send({ ...health, id: null });
    expect(notification.status).toBe(503);
    expect(notification.body.code).toBe("SERVICE_UNAVAILABLE");
    await repositories.clientAgentAccess.removeAccess(client.clientId, agentId);
    const revoked = await send(health);
    expect(revoked.status).toBe(403);
    expect(revoked.body.code).toBe("AGENT_ACCESS_DENIED");
  });

  it("should keep catalog and authorization errors separate from agent_offline", async () => {
    const inactive = await seedAgent({ name: "Inactive", status: "inactive" });
    await seedAgentBinding(mainUserId, inactive.agentId);
    for (const [agentId, status, code] of [
      [randomUUID(), 404, "AGENT_NOT_FOUND"],
      [inactive.agentId, 403, "AGENT_INACTIVE"],
    ] as const) {
      const res = await request(baseUrl)
        .post("/api/v1/agents/commands")
        .set("Authorization", `Bearer ${accessToken}`)
        .send({
          agentId,
          command: { method: "agent.getHealth", id: "offline", catalogVerified: true },
        });
      expect(res.status).toBe(status);
      expect(res.body.code).toBe(code);
      expect(res.body).not.toHaveProperty("response");
    }
  });

  it("should return HTTP 200 with JSON-RPC agent_offline when hub has no live /agents socket", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    agentSocket.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 250));

    const rpcId = `offline-bridge-${Date.now()}`;
    const res = await request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        agentId: testAgentId,
        command: {
          jsonrpc: "2.0",
          method: "rpc.discover",
          id: rpcId,
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.mode).toBe("bridge");
    expect(res.body.agentId).toBe(testAgentId);
    expect(res.body.requestId).toBe(rpcId);
    expect(res.body.response?.type).toBe("single");
    expect(res.body.response?.success).toBe(false);
    expect(res.body.response?.item?.error?.code).toBe(-32_000);
    expect(res.body.response?.item?.error?.message).toBe("agent_offline");
    expect(res.body.response?.item?.error?.data?.reason).toBe("agent_disconnected_at_dispatch");
    expect(res.body.response?.item?.error?.data?.agent_id).toBe(testAgentId);

    agentSocket = ioClient(`${baseUrl}/agents`, {
      auth: { token: agentAccessToken },
      transports: ["websocket"],
    });
    await waitForEvent<unknown>(agentSocket, "connection:ready").then((rawPayload) => {
      const decoded = decodePayloadFrame(rawPayload);
      if (!decoded.ok) {
        throw new Error(`Failed to decode connection:ready: ${decoded.error.message}`);
      }
    });
    const capabilitiesPromise = waitForEvent<unknown>(agentSocket, "agent:capabilities");
    agentSocket.emit(
      "agent:register",
      encodePayloadFrame({
        agentId: testAgentId,
        capabilities: {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        },
      }),
    );
    await capabilitiesPromise;
    if (env.socketAgentProtocolReadyGraceMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, env.socketAgentProtocolReadyGraceMs));
    }
  });

  it("should list connected agents for authenticated users", async () => {
    const response = await request(baseUrl)
      .get("/api/v1/agents")
      .set("Authorization", `Bearer ${accessToken}`);

    expect(response.status).toBe(200);
    expect(Array.isArray(response.body.agents)).toBe(true);
    expect(response.body.count).toBeGreaterThanOrEqual(1);
    expect(
      (response.body.agents as Array<{ agentId?: string }>).some(
        (agent) => agent.agentId === testAgentId,
      ),
    ).toBe(true);
    expect(response.body._diagnostic).toBeUndefined();
  });

  it("should list only agents linked to the user when not admin", async () => {
    const otherEmail = `agents-http-other-${Date.now()}@test.com`;
    const otherPassword = "AgentsHttp2";
    const regOther = await request(baseUrl).post("/api/v1/auth/register").send({
      email: otherEmail,
      password: otherPassword,
    });
    expect(regOther.status).toBe(201);
    await approveRegistrationByToken(baseUrl, regOther.body.approvalToken as string);
    const otherUserId = regOther.body.user.id as string;

    const otherAgentId = randomUUID();
    await seedAgent({
      agentId: otherAgentId,
      name: "Other User Agent",
      cnpjCpf: `other-http-${otherUserId.slice(0, 8)}`,
    });
    await seedAgentBinding(otherUserId, otherAgentId);

    const agentLoginOther = await request(baseUrl).post("/api/v1/auth/agent-login").send({
      email: otherEmail,
      password: otherPassword,
      agentId: otherAgentId,
    });
    expect(agentLoginOther.status).toBe(200);
    const otherAgentAccessToken = agentLoginOther.body.accessToken as string;

    const otherSocket = ioClient(`${baseUrl}/agents`, {
      auth: { token: otherAgentAccessToken },
      transports: ["websocket"],
    });

    try {
      await waitForEvent<unknown>(otherSocket, "connection:ready").then((rawPayload) => {
        const decoded = decodePayloadFrame(rawPayload);
        if (!decoded.ok) {
          throw new Error(`Failed to decode connection:ready: ${decoded.error.message}`);
        }
      });
      const capPromise = waitForEvent<unknown>(otherSocket, "agent:capabilities");
      otherSocket.emit(
        "agent:register",
        encodePayloadFrame({
          agentId: otherAgentId,
          capabilities: {
            protocols: ["jsonrpc-v2"],
            encodings: ["json"],
            compressions: ["none"],
          },
        }),
      );
      await capPromise;
      if (env.socketAgentProtocolReadyGraceMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, env.socketAgentProtocolReadyGraceMs));
      }

      const listRes = await request(baseUrl)
        .get("/api/v1/agents")
        .set("Authorization", `Bearer ${accessToken}`);
      expect(listRes.status).toBe(200);
      const ids = (listRes.body.agents as Array<{ agentId: string }>).map((a) => a.agentId);
      expect(ids).toContain(testAgentId);
      expect(ids).not.toContain(otherAgentId);
    } finally {
      otherSocket.disconnect();
    }
  });

  it("rejects malformed trace metadata on REST before attempting a route", async () => {
    const response = await request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        agentId: "missing",
        command: { method: "rpc.discover", id: "trace-invalid", meta: { tracestate: "invalid" } },
      });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe("VALIDATION_ERROR");
  });

  it("should validate command payload on POST /api/v1/agents/commands", async () => {
    const response = await request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({});

    expect(response.status).toBe(400);
    expect(response.body.code).toBe("VALIDATION_ERROR");
  });

  it("should allow admin to dispatch commands without explicit agent ownership link", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }
    const adminAccessToken = await createAdminAccessToken(baseUrl);
    const requestId = `admin-dispatch-${Date.now()}`;

    const rpcHandled = waitForRpcRequestId(agentSocket, requestId, {
      label: "admin dispatch",
      onMatch: () => {
        agentSocket?.emit(
          "rpc:response",
          encodePayloadFrame({
            jsonrpc: "2.0",
            id: requestId,
            result: { ok: true, source: "admin" },
          }),
        );
      },
    });

    const responsePromise = request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${adminAccessToken}`)
      .send({
        agentId: testAgentId,
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: requestId,
          params: {
            sql: "SELECT 1",
          },
        },
      });

    const [response] = await Promise.all([responsePromise, rpcHandled]);
    expect(response.status).toBe(200);
    expect(response.body.response?.item?.result?.source).toBe("admin");
  });

  it("should reject dispatch during agent protocol readiness grace and accept after it settles", async () => {
    const warmingAgentId = randomUUID();
    await seedAgent({
      agentId: warmingAgentId,
      name: "Warming Agent",
      cnpjCpf: `warm-${warmingAgentId.slice(0, 8)}`,
    });
    await seedAgentBinding(mainUserId, warmingAgentId);

    const warmingLoginResponse = await request(baseUrl).post("/api/v1/auth/agent-login").send({
      email,
      password,
      agentId: warmingAgentId,
    });
    expect(warmingLoginResponse.status).toBe(200);
    const warmingAgentAccessToken = warmingLoginResponse.body.accessToken as string;

    const warmingAgentSocket = ioClient(`${baseUrl}/agents`, {
      auth: { token: warmingAgentAccessToken },
      transports: ["websocket"],
    });

    try {
      await waitForEvent<unknown>(warmingAgentSocket, "connection:ready").then((rawPayload) => {
        const decoded = decodePayloadFrame(rawPayload);
        if (!decoded.ok) {
          throw new Error(`Failed to decode connection:ready: ${decoded.error.message}`);
        }
      });
      const capabilitiesPromise = waitForEvent<unknown>(warmingAgentSocket, "agent:capabilities");
      warmingAgentSocket.emit(
        "agent:register",
        encodePayloadFrame({
          agentId: warmingAgentId,
          capabilities: {
            protocols: ["jsonrpc-v2"],
            encodings: ["json"],
            compressions: ["none"],
          },
        }),
      );
      await capabilitiesPromise;

      const earlyResponse = await request(baseUrl)
        .post("/api/v1/agents/commands")
        .set("Authorization", `Bearer ${accessToken}`)
        .send({
          agentId: warmingAgentId,
          command: {
            jsonrpc: "2.0",
            method: "sql.execute",
            id: `warming-early-${Date.now()}`,
            params: {
              sql: "SELECT 1",
            },
          },
        });

      expect(earlyResponse.status).toBe(503);
      expect(String(earlyResponse.body.message)).toContain("protocol negotiation is not ready");

      await new Promise((resolve) => setTimeout(resolve, env.socketAgentProtocolReadyGraceMs + 30));

      const finalRequestId = `warming-ready-${Date.now()}`;
      const rpcHandled = new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error("Timed out waiting for rpc:request")),
          agentsHttpRpcWaitMs,
        );

        warmingAgentSocket.once("rpc:request", (rawPayload: unknown) => {
          const decoded = decodePayloadFrame(rawPayload);
          if (!decoded.ok || !isRecord(decoded.value.data)) {
            clearTimeout(timeout);
            reject(new Error("Invalid rpc:request payload"));
            return;
          }

          const requestId = toRequestId(decoded.value.data.id);
          if (requestId !== finalRequestId) {
            clearTimeout(timeout);
            reject(new Error(`Unexpected request id: ${requestId ?? "<null>"}`));
            return;
          }

          warmingAgentSocket.emit(
            "rpc:response",
            encodePayloadFrame({
              jsonrpc: "2.0",
              id: requestId,
              result: { ok: true, stage: "ready" },
            }),
          );
          clearTimeout(timeout);
          resolve();
        });
      });

      const readyResponsePromise = request(baseUrl)
        .post("/api/v1/agents/commands")
        .set("Authorization", `Bearer ${accessToken}`)
        .send({
          agentId: warmingAgentId,
          command: {
            jsonrpc: "2.0",
            method: "sql.execute",
            id: finalRequestId,
            params: {
              sql: "SELECT 1",
            },
          },
        });

      const [readyResponse] = await Promise.all([readyResponsePromise, rpcHandled]);
      expect(readyResponse.status).toBe(200);
      expect(readyResponse.body.response?.success).toBe(true);
      expect(readyResponse.body.response?.item?.result?.stage).toBe("ready");
    } finally {
      warmingAgentSocket.disconnect();
    }
  });

  it("should require explicit agent:ready when the agent advertises protocolReadyAck", async () => {
    const explicitAgentId = randomUUID();
    await seedAgent({
      agentId: explicitAgentId,
      name: "Explicit Agent",
      cnpjCpf: `explicit-${explicitAgentId.slice(0, 8)}`,
    });
    await seedAgentBinding(mainUserId, explicitAgentId);

    const loginResponse = await request(baseUrl).post("/api/v1/auth/agent-login").send({
      email,
      password,
      agentId: explicitAgentId,
    });
    expect(loginResponse.status).toBe(200);
    const explicitAgentAccessToken = loginResponse.body.accessToken as string;

    const explicitAgentSocket = ioClient(`${baseUrl}/agents`, {
      auth: { token: explicitAgentAccessToken },
      transports: ["websocket"],
    });

    try {
      await waitForEvent<unknown>(explicitAgentSocket, "connection:ready").then((rawPayload) => {
        const decoded = decodePayloadFrame(rawPayload);
        if (!decoded.ok) {
          throw new Error(`Failed to decode connection:ready: ${decoded.error.message}`);
        }
      });
      const capabilitiesPromise = waitForEvent<unknown>(explicitAgentSocket, "agent:capabilities");
      explicitAgentSocket.emit(
        "agent:register",
        encodePayloadFrame({
          agentId: explicitAgentId,
          capabilities: {
            protocols: ["jsonrpc-v2"],
            encodings: ["json"],
            compressions: ["none"],
            extensions: {
              protocolReadyAck: true,
            },
          },
        }),
      );
      await capabilitiesPromise;
      await new Promise((resolve) => setTimeout(resolve, env.socketAgentProtocolReadyGraceMs + 30));

      const blockedResponse = await request(baseUrl)
        .post("/api/v1/agents/commands")
        .set("Authorization", `Bearer ${accessToken}`)
        .send({
          agentId: explicitAgentId,
          command: {
            jsonrpc: "2.0",
            method: "sql.execute",
            id: `explicit-not-ready-${Date.now()}`,
            params: {
              sql: "SELECT 1",
            },
          },
        });
      expect(blockedResponse.status).toBe(503);
      expect(String(blockedResponse.body.message)).toContain("protocol negotiation is not ready");

      emitAgentReady(explicitAgentSocket, explicitAgentId);

      const finalRequestId = `explicit-ready-${Date.now()}`;
      const rpcHandled = new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error("Timed out waiting for rpc:request")),
          agentsHttpRpcWaitMs,
        );

        explicitAgentSocket.once("rpc:request", (rawPayload: unknown) => {
          const decoded = decodePayloadFrame(rawPayload);
          if (!decoded.ok || !isRecord(decoded.value.data)) {
            clearTimeout(timeout);
            reject(new Error("Invalid rpc:request payload"));
            return;
          }

          const requestId = toRequestId(decoded.value.data.id);
          if (requestId !== finalRequestId) {
            clearTimeout(timeout);
            reject(new Error(`Unexpected request id: ${requestId ?? "<null>"}`));
            return;
          }

          explicitAgentSocket.emit(
            "rpc:response",
            encodePayloadFrame({
              jsonrpc: "2.0",
              id: requestId,
              result: { ok: true, stage: "explicit-ready" },
            }),
          );
          clearTimeout(timeout);
          resolve();
        });
      });

      const readyResponsePromise = request(baseUrl)
        .post("/api/v1/agents/commands")
        .set("Authorization", `Bearer ${accessToken}`)
        .send({
          agentId: explicitAgentId,
          command: {
            jsonrpc: "2.0",
            method: "sql.execute",
            id: finalRequestId,
            params: {
              sql: "SELECT 1",
            },
          },
        });

      const [readyResponse] = await Promise.all([readyResponsePromise, rpcHandled]);
      expect(readyResponse.status).toBe(200);
      expect(readyResponse.body.response?.success).toBe(true);
      expect(readyResponse.body.response?.item?.result?.stage).toBe("explicit-ready");
    } finally {
      explicitAgentSocket.disconnect();
    }
  });

  it("should proxy command to a connected agent and return normalized response", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    const rpcHandled = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Timed out waiting for rpc:request")),
        agentsHttpRpcWaitMs,
      );

      agentSocket?.once("rpc:request", (rawPayload: unknown) => {
        const decoded = decodePayloadFrame(rawPayload);
        if (!decoded.ok || !isRecord(decoded.value.data)) {
          clearTimeout(timeout);
          reject(new Error("Invalid rpc:request payload"));
          return;
        }

        const requestId = toRequestId(decoded.value.data.id);
        if (!requestId) {
          clearTimeout(timeout);
          reject(new Error("Missing rpc request id"));
          return;
        }

        agentSocket?.emit(
          "rpc:response",
          encodePayloadFrame({
            jsonrpc: "2.0",
            id: requestId,
            result: {
              ok: true,
              rows: [{ id: 1, name: "alpha" }],
            },
          }),
        );
        clearTimeout(timeout);
        resolve();
      });
    });

    const responsePromise = request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        agentId: testAgentId,
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: "single-req-1",
          params: {
            sql: "SELECT 1",
            client_token: "token-value",
          },
        },
      });

    const [response] = await Promise.all([responsePromise, rpcHandled]);
    expect(response.status).toBe(200);
    expect(response.body.mode).toBe("bridge");
    expect(response.body.agentId).toBe(testAgentId);
    expect(response.body.requestId).toBeDefined();
    expect(response.body.response?.type).toBe("single");
    expect(response.body.response?.success).toBe(true);
  });

  it("should preserve execution_mode and sql_handling_mode when another RPC arrives first", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    const requestId = "req-preserve-1";
    const rpcHandled = waitForRpcRequestId(agentSocket, requestId, {
      label: "preserve execution mode",
      onMatch: (data) => {
        expect(data.method).toBe("sql.execute");
        const params = isRecord(data.params) ? data.params : {};
        const options = isRecord(params.options) ? params.options : {};
        expect(options.execution_mode).toBe("preserve");

        agentSocket?.emit(
          "rpc:response",
          encodePayloadFrame({
            jsonrpc: "2.0",
            id: requestId,
            result: {
              execution_id: "exec-preserve-1",
              started_at: "2026-03-19T10:00:00Z",
              finished_at: "2026-03-19T10:00:01Z",
              sql_handling_mode: "preserve",
              max_rows_handling: "response_truncation",
              rows: [{ id: 1 }],
              row_count: 1,
              affected_rows: 0,
              column_metadata: [{ name: "id" }],
            },
          }),
        );
      },
    });

    const otherId = "interleaved-health";
    const otherHandled = waitForRpcRequestId(agentSocket, otherId, {
      label: "interleaved health",
      onMatch: (data) => {
        expect(data.method).toBe("agent.getHealth");
        agentSocket?.emit(
          "rpc:response",
          encodePayloadFrame({ jsonrpc: "2.0", id: otherId, result: { ok: true } }),
        );
      },
    });
    const otherResponse = request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        agentId: testAgentId,
        command: { jsonrpc: "2.0", method: "agent.getHealth", id: otherId },
      });
    const responsePromise = request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        agentId: testAgentId,
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: requestId,
          params: {
            sql: "SELECT * FROM users LIMIT 10",
            client_token: "token-value",
            options: { execution_mode: "preserve" },
          },
        },
      });

    const [response] = await Promise.all([
      Promise.all([otherResponse, otherHandled]).then(([health]) => {
        expect(health.status).toBe(200);
        expect(health.body.response?.item?.result).toEqual({ ok: true });
        return responsePromise;
      }),
      rpcHandled,
    ]);
    expect(response.status).toBe(200);
    expect(response.body.response?.type).toBe("single");
    expect(response.body.response?.success).toBe(true);
    const result = response.body.response?.item?.result;
    expect(result).toBeDefined();
    expect(result?.sql_handling_mode).toBe("preserve");
    expect(result?.max_rows_handling).toBe("response_truncation");
  });

  it("should normalize preserve_sql to execution_mode before sending to agent", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    const targetRequestId = "req-preserve-sql-1";
    const rpcHandled = waitForRpcRequestId(agentSocket, targetRequestId, {
      label: "preserve-sql normalization",
      onMatch: (data) => {
        const params = isRecord(data.params) ? data.params : {};
        const options = isRecord(params.options) ? params.options : {};
        expect(options.execution_mode).toBe("preserve");
        expect(options.preserve_sql).toBeUndefined();

        const requestId = toRequestId(data.id);
        if (!requestId) {
          throw new Error("Missing rpc request id");
        }

        agentSocket?.emit(
          "rpc:response",
          encodePayloadFrame({
            jsonrpc: "2.0",
            id: requestId,
            result: {
              execution_id: "exec-norm-1",
              started_at: "2026-03-19T10:00:00Z",
              finished_at: "2026-03-19T10:00:01Z",
              rows: [],
              row_count: 0,
              affected_rows: 0,
              column_metadata: [],
            },
          }),
        );
      },
    });

    const responsePromise = request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        agentId: testAgentId,
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: targetRequestId,
          params: {
            sql: "SELECT 1",
            client_token: "token-value",
            options: { preserve_sql: true },
          },
        },
      });

    const [response] = await Promise.all([responsePromise, rpcHandled]);
    expect(response.status).toBe(200);
  });

  it("should assign UUID when JSON-RPC id is omitted and return 200", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    const rpcHandled = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Timed out waiting for rpc:request")),
        agentsHttpRpcWaitMs,
      );

      agentSocket?.once("rpc:request", (rawPayload: unknown) => {
        const decoded = decodePayloadFrame(rawPayload);
        if (!decoded.ok || !isRecord(decoded.value.data)) {
          clearTimeout(timeout);
          reject(new Error("Invalid rpc:request payload"));
          return;
        }

        const wireId = toRequestId(decoded.value.data.id);
        if (
          !wireId ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(wireId)
        ) {
          clearTimeout(timeout);
          reject(new Error("Expected auto-generated UUID in command.id"));
          return;
        }

        agentSocket?.emit(
          "rpc:response",
          encodePayloadFrame({
            jsonrpc: "2.0",
            id: wireId,
            result: { ok: true, source: "auto-id" },
          }),
        );

        clearTimeout(timeout);
        resolve();
      });
    });

    const responsePromise = request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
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

    const [response] = await Promise.all([responsePromise, rpcHandled]);
    expect(response.status).toBe(200);
    expect(response.body.mode).toBe("bridge");
    expect(response.body.agentId).toBe(testAgentId);
    expect(response.body.requestId).toBeDefined();
    expect(response.body.response?.item?.result?.source).toBe("auto-id");
  });

  it("should treat JSON-RPC id null as notification and return 202", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    const notificationSql = "INSERT INTO logs (msg) VALUES ('ping')";
    const rpcHandled = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        agentSocket?.off("rpc:request", onRpcRequest);
        reject(new Error("Timed out waiting for notification rpc:request"));
      }, agentsHttpRpcWaitMs);

      const onRpcRequest = (rawPayload: unknown): void => {
        const decoded = decodePayloadFrame(rawPayload);
        if (!decoded.ok || !isRecord(decoded.value.data)) {
          return;
        }

        const data = decoded.value.data;
        const params = isRecord(data.params) ? data.params : {};
        if (data.id !== null || data.method !== "sql.execute" || params.sql !== notificationSql) {
          return;
        }

        clearTimeout(timeout);
        agentSocket?.off("rpc:request", onRpcRequest);
        resolve();
      };

      agentSocket?.on("rpc:request", onRpcRequest);
    });

    const responsePromise = request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        agentId: testAgentId,
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: null,
          params: {
            sql: notificationSql,
            client_token: "token-value",
          },
        },
      });

    const [response] = await Promise.all([responsePromise, rpcHandled]);
    expect(response.status).toBe(202);
    expect(response.body.mode).toBe("bridge");
    expect(response.body.agentId).toBe(testAgentId);
    expect(response.body.requestId).toBeDefined();
    expect(response.body.notification).toBe(true);
    expect(response.body.acceptedCommands).toBe(1);
  });

  it("should proxy JSON-RPC batch and return normalized batch response", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    const rpcHandled = new Promise<void>((resolve, reject) => {
      const fail = (error: Error): void => {
        clearTimeout(timeout);
        agentSocket?.off("rpc:request", onRpcRequest);
        reject(error);
      };
      const finish = (): void => {
        clearTimeout(timeout);
        agentSocket?.off("rpc:request", onRpcRequest);
        resolve();
      };
      const timeout = setTimeout(
        () => fail(new Error("Timed out waiting for batch rpc:request")),
        agentsHttpRpcWaitMs,
      );

      const onRpcRequest = (rawPayload: unknown): void => {
        const decoded = decodePayloadFrame(rawPayload);
        if (!decoded.ok || !Array.isArray(decoded.value.data)) {
          return;
        }

        const requestIds = decoded.value.data
          .map((item) => (isRecord(item) ? toRequestId(item.id) : null))
          .filter((id): id is string => id !== null);
        if (!requestIds.includes("batch-q1") || !requestIds.includes("batch-q2")) {
          return;
        }

        if (requestIds.length !== 2) {
          fail(new Error("Expected exactly two batch IDs"));
          return;
        }
        const firstId = requestIds.at(0);
        const secondId = requestIds.at(1);
        if (!firstId || !secondId) {
          fail(new Error("Missing batch correlation ids"));
          return;
        }

        agentSocket?.emit(
          "rpc:response",
          encodePayloadFrame([
            {
              jsonrpc: "2.0",
              id: firstId,
              result: { ok: true, row_count: 1 },
            },
            {
              jsonrpc: "2.0",
              id: secondId,
              result: { ok: true, row_count: 1 },
            },
          ]),
        );

        finish();
      };

      agentSocket?.on("rpc:request", onRpcRequest);
    });

    const responsePromise = request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        agentId: testAgentId,
        command: [
          {
            jsonrpc: "2.0",
            method: "sql.execute",
            id: "batch-q1",
            params: {
              sql: "SELECT 1",
              client_token: "token-value",
            },
          },
          {
            jsonrpc: "2.0",
            method: "sql.execute",
            id: "batch-q2",
            params: {
              sql: "SELECT 2",
              client_token: "token-value",
            },
          },
        ],
      });

    const [response] = await Promise.all([responsePromise, rpcHandled]);
    expect(response.status).toBe(200);
    expect(response.body.mode).toBe("bridge");
    expect(response.body.response?.type).toBe("batch");
    expect(response.body.response?.success).toBe(true);
    expect(Array.isArray(response.body.response?.items)).toBe(true);
    expect(response.body.response.items).toHaveLength(2);
  });

  it("should proxy mixed batch and keep notification items out of normalized response", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    const rpcHandled = new Promise<void>((resolve, reject) => {
      const fail = (error: Error): void => {
        clearTimeout(timeout);
        agentSocket?.off("rpc:request", onRpcRequest);
        reject(error);
      };
      const finish = (): void => {
        clearTimeout(timeout);
        agentSocket?.off("rpc:request", onRpcRequest);
        resolve();
      };
      const onRpcRequest = (rawPayload: unknown): void => {
        const decoded = decodePayloadFrame(rawPayload);
        if (!decoded.ok || !Array.isArray(decoded.value.data)) {
          return;
        }

        const forwardedItems = decoded.value.data.filter((item): item is Record<string, unknown> =>
          isRecord(item),
        );
        const ids = forwardedItems
          .map((item) => toRequestId(item.id))
          .filter((id): id is string => id !== null);
        if (!ids.includes("mix-q1") || !ids.includes("mix-q2")) {
          return;
        }
        if (forwardedItems.length !== 3) {
          fail(new Error("Expected three forwarded batch items"));
          return;
        }
        if (ids.length !== 2) {
          fail(new Error("Expected exactly two correlated ids in mixed batch"));
          return;
        }

        agentSocket?.emit(
          "rpc:response",
          encodePayloadFrame([
            {
              jsonrpc: "2.0",
              id: "mix-q1",
              result: { ok: true, row_count: 1 },
            },
            {
              jsonrpc: "2.0",
              id: "mix-q2",
              result: { ok: true, row_count: 1 },
            },
          ]),
        );
        finish();
      };
      const timeout = setTimeout(
        () => fail(new Error("Timed out waiting for mixed-batch rpc:request")),
        agentsHttpRpcWaitMs,
      );

      agentSocket?.on("rpc:request", onRpcRequest);
    });

    const responsePromise = request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        agentId: testAgentId,
        command: [
          {
            jsonrpc: "2.0",
            method: "sql.execute",
            id: "mix-q1",
            params: {
              sql: "SELECT 1",
            },
          },
          {
            jsonrpc: "2.0",
            method: "sql.execute",
            id: null,
            params: {
              sql: "INSERT INTO logs (msg) VALUES ('ok')",
            },
          },
          {
            jsonrpc: "2.0",
            method: "sql.execute",
            id: "mix-q2",
            params: {
              sql: "SELECT 2",
            },
          },
        ],
      });

    const [response] = await Promise.all([responsePromise, rpcHandled]);
    expect(response.status).toBe(200);
    expect(response.body.mode).toBe("bridge");
    expect(response.body.response?.type).toBe("batch");
    expect(response.body.response?.success).toBe(true);
    expect(Array.isArray(response.body.response?.items)).toBe(true);
    expect(response.body.response.items).toHaveLength(2);
    expect(
      response.body.response.items.every(
        (item: { id?: string | number | null }) => item.id !== null,
      ),
    ).toBe(true);
  });

  it("should accept rpc:response before rpc:request_ack", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    const rpcHandled = new Promise<void>((resolve, reject) => {
      const fail = (error: Error): void => {
        clearTimeout(timeout);
        agentSocket?.off("rpc:request", onRpcRequest);
        reject(error);
      };
      const finish = (): void => {
        clearTimeout(timeout);
        agentSocket?.off("rpc:request", onRpcRequest);
        resolve();
      };
      const onRpcRequest = (rawPayload: unknown): void => {
        const decoded = decodePayloadFrame(rawPayload);
        if (!decoded.ok || !isRecord(decoded.value.data)) {
          return;
        }

        const requestId = toRequestId(decoded.value.data.id);
        if (requestId !== "out-of-order-ack") {
          return;
        }

        agentSocket?.emit(
          "rpc:response",
          encodePayloadFrame({
            jsonrpc: "2.0",
            id: requestId,
            result: {
              ok: true,
              order: "response_first",
            },
          }),
        );

        setTimeout(() => {
          agentSocket?.emit(
            "rpc:request_ack",
            encodePayloadFrame({
              request_id: requestId,
              received_at: new Date().toISOString(),
            }),
          );
        }, 10);

        finish();
      };
      const timeout = setTimeout(
        () => fail(new Error("Timed out waiting for rpc:request out-of-order-ack")),
        agentsHttpRpcWaitMs,
      );

      agentSocket?.on("rpc:request", onRpcRequest);
    });

    const responsePromise = request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        agentId: testAgentId,
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: "out-of-order-ack",
          params: {
            sql: "SELECT 1",
            client_token: "token-value",
          },
        },
      });

    const [response] = await Promise.all([responsePromise, rpcHandled]);
    expect(response.status).toBe(200);
    expect(response.body.response?.type).toBe("single");
    expect(response.body.response?.success).toBe(true);
    expect(response.body.response?.item?.result?.order).toBe("response_first");
  });

  it("should handle malformed rpc:response flood without crashing the bridge", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    const malformedFloodRequestId = "malformed-flood-req";
    const rpcHandled = waitForRpcRequestId(agentSocket, malformedFloodRequestId, {
      label: "malformed rpc:response flood",
      onMatch: () => {
        for (let index = 0; index < 40; index += 1) {
          agentSocket?.emit("rpc:response", "not-a-payload-frame");
        }
      },
    });

    const startedAtMs = Date.now();
    const responsePromise = request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        agentId: testAgentId,
        timeoutMs: 300,
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: malformedFloodRequestId,
          params: {
            sql: "SELECT 1",
          },
        },
      });

    const [response] = await Promise.all([responsePromise, rpcHandled]);
    const elapsedMs = Date.now() - startedAtMs;

    expect(response.status).toBe(503);
    expect(response.body.code).toBe("SERVICE_UNAVAILABLE");
    expect(elapsedMs).toBeLessThan(3_000);
  });

  it("should release pending correlation when HTTP client aborts", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    const abortedRequestId = "aborted-request-id";
    for (let index = 0; index < 40; index += 1) {
      agentSocket.emit("rpc:response", "not-a-payload-frame");
    }
    const firstRequestSeen = waitForRpcRequestId(agentSocket, abortedRequestId, {
      label: "first aborted",
    });

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finalize = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        resolve();
      };

      const requestBody = JSON.stringify({
        agentId: testAgentId,
        timeoutMs: 30_000,
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: abortedRequestId,
          params: {
            sql: "SELECT pg_sleep(10)",
          },
        },
      });
      const url = new URL(`${baseUrl}/api/v1/agents/commands`);

      const req = httpRequest(
        {
          method: "POST",
          hostname: url.hostname,
          port: Number(url.port),
          path: url.pathname,
          headers: {
            "content-type": "application/json",
            "content-length": Buffer.byteLength(requestBody),
            authorization: `Bearer ${accessToken}`,
          },
        },
        (res) => {
          res.resume();
          res.on("end", finalize);
        },
      );

      req.on("error", finalize);
      req.write(requestBody);
      req.end();

      firstRequestSeen
        .then(() => {
          req.destroy();
          setTimeout(finalize, 120);
        })
        .catch(reject);
    });

    const secondRequestHandled = waitForRpcRequestId(agentSocket, abortedRequestId, {
      label: "second reused-id",
      onMatch: () => {
        agentSocket?.emit(
          "rpc:response",
          encodePayloadFrame({
            jsonrpc: "2.0",
            id: abortedRequestId,
            result: { ok: true },
          }),
        );
      },
    });

    const secondResponsePromise = request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        agentId: testAgentId,
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: abortedRequestId,
          params: {
            sql: "SELECT 1",
          },
        },
      });

    const [secondResponse] = await Promise.all([secondResponsePromise, secondRequestHandled]);
    expect(secondResponse.status).toBe(200);
    expect(secondResponse.body.response?.success).toBe(true);
  });

  it("should return 503 with Retry-After under per-agent overload burst", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    if (env.socketRestAgentMaxInflight <= 0) {
      return;
    }

    const overloadAccessToken = await createAdminAccessToken(baseUrl);

    // Hold agent responses so HTTP handlers can fill inflight+queue before any release (avoids race).
    const rpcResponseDelayMs = Math.max(env.socketRestAgentQueueWaitMs + 150, 5000);

    const onRpcRequest = (rawPayload: unknown): void => {
      const decoded = decodePayloadFrame(rawPayload);
      if (!decoded.ok || !isRecord(decoded.value.data)) {
        return;
      }

      const requestId = toRequestId(decoded.value.data.id);
      if (!requestId || !requestId.startsWith("overload-")) {
        return;
      }

      setTimeout(() => {
        agentSocket?.emit(
          "rpc:response",
          encodePayloadFrame({
            jsonrpc: "2.0",
            id: requestId,
            result: { ok: true },
          }),
        );
      }, rpcResponseDelayMs);
    };
    agentSocket.on("rpc:request", onRpcRequest);

    const capacity = env.socketRestAgentMaxInflight + env.socketRestAgentMaxQueue;
    const requestCount = capacity + Math.max(16, Math.min(256, Math.ceil(capacity * 0.15)));

    const postOverloadCommand = (
      index: number,
    ): Promise<{ status: number; headers: Record<string, unknown>; body: unknown }> =>
      new Promise((resolve, reject) => {
        const endpoint = new URL("/api/v1/agents/commands", baseUrl);
        const payload = JSON.stringify({
          agentId: testAgentId,
          timeoutMs: rpcResponseDelayMs + 15_000,
          command: {
            jsonrpc: "2.0",
            method: "sql.execute",
            id: `overload-${index}`,
            params: {
              sql: "SELECT 1",
            },
          },
        });

        const req = httpRequest(
          {
            protocol: endpoint.protocol,
            hostname: endpoint.hostname,
            port: endpoint.port === "" ? undefined : Number(endpoint.port),
            path: `${endpoint.pathname}`,
            method: "POST",
            agent: restBridgeOverloadHttpAgent,
            headers: {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(payload),
              Authorization: `Bearer ${overloadAccessToken}`,
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (chunk: Buffer) => chunks.push(chunk));
            res.on("end", () => {
              const raw = Buffer.concat(chunks).toString("utf8");
              let body: unknown = {};
              if (raw.length > 0) {
                try {
                  body = JSON.parse(raw) as unknown;
                } catch {
                  body = raw;
                }
              }
              resolve({
                status: res.statusCode ?? 0,
                headers: res.headers as Record<string, unknown>,
                body,
              });
            });
          },
        );
        req.on("error", reject);
        req.write(payload);
        req.end();
      });

    const requests = Array.from({ length: requestCount }, (_item, index) =>
      postOverloadCommand(index),
    );

    try {
      const responses = await Promise.all(requests);
      const rejectedWithRetryAfter = responses.filter((item) => {
        const ra = item.headers["retry-after"];
        const retryAfterStr = Array.isArray(ra) ? ra[0] : ra;
        return item.status === 503 && typeof retryAfterStr === "string";
      });

      expect(rejectedWithRetryAfter.length).toBeGreaterThan(0);
      expect(
        rejectedWithRetryAfter.some((item) => {
          const ra = item.headers["retry-after"];
          const value = Number(Array.isArray(ra) ? ra[0] : ra);
          return Number.isFinite(value) && value >= 1;
        }),
      ).toBe(true);
      expect(
        rejectedWithRetryAfter.some((item) => {
          const recordBody = item.body;
          if (!isRecord(recordBody) || !isRecord(recordBody.details)) {
            return false;
          }
          const retryMs = recordBody.details.retry_after_ms;
          return typeof retryMs === "number" && retryMs >= 0;
        }),
      ).toBe(true);
    } finally {
      agentSocket.off("rpc:request", onRpcRequest);
      // Let delayed overload rpc:response timers finish so later tests do not see ack retries.
      await new Promise((resolve) => setTimeout(resolve, rpcResponseDelayMs + 250));
    }
  }, 30_000);

  it("should fail fast when agent returns an invalid rpc:response frame", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    const requestId = `invalid-frame-${Date.now()}`;

    const rpcHandled = waitForRpcRequestId(agentSocket, requestId, {
      label: "invalid rpc:response",
      onMatch: () => {
        agentSocket?.emit("rpc:response", {
          schemaVersion: "1.0",
          enc: "json",
          cmp: "none",
          contentType: "application/json",
          originalSize: 1,
          compressedSize: 1,
          payload: Buffer.from("{"),
          requestId,
        });
      },
    });

    const startedAtMs = Date.now();
    const responsePromise = request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        agentId: testAgentId,
        timeoutMs: 30_000,
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: requestId,
          params: {
            sql: "SELECT 1",
          },
        },
      });

    const [response] = await Promise.all([responsePromise, rpcHandled]);
    const elapsedMs = Date.now() - startedAtMs;

    expect(response.status).toBe(503);
    expect(response.body.code).toBe("SERVICE_UNAVAILABLE");
    expect(response.body.error.details).toEqual({ commandDispatched: true, outcomeUnknown: true });
    expect(String(response.body.message)).toContain("Failed to decode agent rpc:response frame");
    expect(elapsedMs).toBeLessThan(5_000);
  });

  it("preserves materialized multi_result sets and ordered counts without a stream pull", async () => {
    const socket = agentSocket;
    if (!socket) throw new Error("Agent socket not initialized");
    const id = randomUUID();
    const first = {
      index: 0,
      rows: [{ n: 1, id: "9007199254740993", id_2: "合計", binary: "AAH/" }],
      row_count: 1,
    };
    const second = {
      index: 1,
      rows: [{ other: null, date: "2026-12-27T00:00:00.000Z" }],
      row_count: 1,
    };
    const result = {
      multi_result: true,
      rows: first.rows,
      row_count: 1,
      truncated: true,
      result_set_count: 2,
      result_sets: [first, second],
      item_count: 3,
      items: [
        { ...first, type: "result_set", result_set_index: 0 },
        { type: "row_count", index: 1, affected_rows: 0 },
        { ...second, type: "result_set", index: 2, result_set_index: 1 },
      ],
    };
    let pulls = 0;
    const countPull = (): void => {
      pulls++;
    };
    socket.on("rpc:stream.pull", countPull);
    try {
      const options = { multi_result: true, prefer_db_streaming: true };
      const handled = waitForRpcRequestId(socket, id, {
        label: "materialized multi_result",
        onMatch: (data) => {
          expect(data.params).toMatchObject({ options });
          socket.emit("rpc:response", encodePayloadFrame({ jsonrpc: "2.0", id, result }));
        },
      });
      const [response] = await Promise.all([
        request(baseUrl)
          .post("/api/v1/agents/commands")
          .set("Authorization", `Bearer ${accessToken}`)
          .send({
            agentId: testAgentId,
            command: {
              jsonrpc: "2.0",
              id,
              method: "sql.execute",
              params: { sql: "SELECT 1; SELECT 2", options },
            },
          }),
        handled,
      ]);
      expect(response.status).toBe(200);
      expect(response.body.response.item.result).toEqual(result);
      expect(pulls).toBe(0);
    } finally {
      socket.off("rpc:stream.pull", countPull);
    }
  });

  it.each([
    { count: 2501, options: { prefer_db_streaming: true, max_rows: 3000 } },
    { count: 2, options: { max_rows: 500 } },
  ])(
    "materializes native SQL chunks and complete sent before rpc:response for $count rows",
    async ({ count, options }) => {
      const socket = agentSocket;
      if (!socket) throw new Error("Agent socket not initialized");
      const id = randomUUID();
      const stream_id = randomUUID();
      const rows = Array.from({ length: count }, (_, i) => ({ id: i + 1 }));
      const handled = waitForRpcRequestId(socket, id, {
        label: "native stream before response",
        onMatch: () => {
          for (let i = 0; i * 500 < rows.length; i++)
            socket.emit(
              "rpc:chunk",
              encodePayloadFrame(
                {
                  stream_id,
                  request_id: id,
                  chunk_index: i,
                  rows: rows.slice(i * 500, (i + 1) * 500),
                },
                { requestId: id, compressionThreshold: 1 },
              ),
            );
          socket.emit(
            "rpc:complete",
            encodePayloadFrame(
              { stream_id, request_id: id, total_rows: rows.length },
              { requestId: id },
            ),
          );
          socket.emit(
            "rpc:response",
            encodePayloadFrame(
              { jsonrpc: "2.0", id, result: { stream_id, rows: [], row_count: 0 } },
              { requestId: id },
            ),
          );
        },
      });
      const [response] = await Promise.all([
        request(baseUrl)
          .post("/api/v1/agents/commands")
          .set("Authorization", `Bearer ${accessToken}`)
          .send({
            agentId: testAgentId,
            timeoutMs: 3000,
            command: {
              jsonrpc: "2.0",
              id,
              method: "sql.execute",
              params: { sql: "SELECT 1", options },
            },
          }),
        handled,
      ]);
      expect(response.status).toBe(200);
      expect(response.body.response.item.result).toEqual({
        rows,
        row_count: count,
        total_rows: count,
      });
    },
  );

  it.each([
    {
      label: "legacy aborted terminal",
      aborted: true,
      error: { code: -32105, message: "Stream refused" },
    },
    {
      label: "capacity refusal before ODBC",
      aborted: false,
      error: {
        code: -32102,
        message: "Stream capacity exceeded",
        data: {
          reason: "sql_execution_failed",
          subreason: "stream_capacity_exceeded",
          category: "sql",
          retryable: false,
        },
      },
    },
    {
      label: "SQL failure unrelated to stream capacity",
      aborted: false,
      error: {
        code: -32102,
        message: "SQL execution failed",
        data: { reason: "sql_execution_failed", category: "sql", retryable: false },
      },
    },
    {
      label: "actual size limit",
      aborted: false,
      error: {
        code: -32105,
        message: "Result too large",
        data: { reason: "result_too_large", category: "sql", retryable: false },
      },
    },
  ])(
    "preserves $label while another REST stream holds the only slot",
    async ({ aborted, error }) => {
      const socket = agentSocket;
      if (!socket) throw new Error("Agent socket not initialized");
      const owner = randomUUID();
      const refused = randomUUID();
      const stream_id = randomUUID();
      const execute = (id: string): request.Test =>
        request(baseUrl)
          .post("/api/v1/agents/commands")
          .set("Authorization", `Bearer ${accessToken}`)
          .send({
            agentId: testAgentId,
            command: { jsonrpc: "2.0", id, method: "sql.execute", params: { sql: "SELECT 1" } },
          });
      const active = waitForEvent(socket, "rpc:stream.pull");
      const opened = waitForRpcRequestId(socket, owner, {
        label: "stream owner",
        onMatch: () => {
          socket.emit(
            "rpc:response",
            encodePayloadFrame({
              jsonrpc: "2.0",
              id: owner,
              result: { stream_id, rows: [{ n: 1 }] },
            }),
          );
        },
      });
      const rejected = waitForRpcRequestId(socket, refused, {
        label: "concurrent refusal",
        onMatch: () => {
          if (aborted)
            socket.emit(
              "rpc:complete",
              encodePayloadFrame(
                {
                  stream_id: randomUUID(),
                  request_id: refused,
                  total_rows: 0,
                  terminal_status: "aborted",
                },
                { requestId: refused },
              ),
            );
          socket.emit(
            "rpc:response",
            encodePayloadFrame({ jsonrpc: "2.0", id: refused, error }, { requestId: refused }),
          );
        },
      });
      const [first, second] = await Promise.all([
        execute(owner),
        active.then(async () => {
          try {
            return await execute(refused);
          } finally {
            socket.emit(
              "rpc:complete",
              encodePayloadFrame({ stream_id, request_id: owner, total_rows: 1 }),
            );
          }
        }),
        opened,
        rejected,
      ]);
      expect(first.status).toBe(200);
      expect(first.body.response.item.result.rows).toEqual([{ n: 1 }]);
      expect(second.status).toBe(200);
      expect(second.headers["retry-after"]).toBeUndefined();
      expect(second.body.response.item).toEqual({ id: refused, success: false, error });
    },
  );

  it.each([
    { label: "wrong total", indexes: [0], total: 3 },
    { label: "duplicate index", indexes: [0, 0], total: 3 },
    { label: "terminal error", indexes: [0], total: 2, terminal_status: "error" },
    { label: "complete", indexes: [0, 1], total: 3 },
  ])(
    "checks REST SQL stream integrity for $label",
    async ({ label, indexes, total, terminal_status }) => {
      const socket = agentSocket;
      if (!socket) throw new Error("Agent socket not initialized");
      const id = randomUUID();
      const stream_id = randomUUID();
      const handled = waitForRpcRequestId(socket, id, {
        label,
        onMatch: () => {
          socket.once("rpc:stream.pull", () => {
            for (const chunk_index of indexes) {
              socket.emit(
                "rpc:chunk",
                encodePayloadFrame({
                  stream_id,
                  request_id: id,
                  chunk_index,
                  rows: [{ n: chunk_index + 1 }],
                }),
              );
            }
            socket.emit(
              "rpc:complete",
              encodePayloadFrame({
                stream_id,
                request_id: id,
                total_rows: total,
                terminal_status,
              }),
            );
          });
          socket.emit(
            "rpc:response",
            encodePayloadFrame({
              jsonrpc: "2.0",
              id,
              result: { stream_id, rows: [{ n: 0 }], row_count: 1, returned_rows: 3 },
            }),
          );
        },
      });
      const [response] = await Promise.all([
        request(baseUrl)
          .post("/api/v1/agents/commands")
          .set("Authorization", `Bearer ${accessToken}`)
          .send({
            agentId: testAgentId,
            command: { jsonrpc: "2.0", id, method: "sql.execute", params: { sql: "SELECT 1" } },
          }),
        handled,
      ]);
      if (label === "complete") {
        expect(response.status).toBe(200);
        expect(response.body.response.item.result).toEqual({
          rows: [{ n: 0 }, { n: 1 }, { n: 2 }],
          row_count: 3,
          returned_rows: 3,
          total_rows: 3,
        });
      } else {
        expect(response.status).toBe(503);
        expect(response.body.code).toBe("SERVICE_UNAVAILABLE");
        expect(response.body.error.details).toEqual({
          commandDispatched: true,
          outcomeUnknown: true,
        });
        expect(response.body).not.toHaveProperty("response");
      }
    },
  );

  it("should return 503 when a materialized REST SQL stream ends abnormally", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    const streamReqId = `rest-stream-terminal-${Date.now()}`;
    const streamId = `sid-terminal-${Date.now()}`;

    const rpcHandled = waitForRpcRequestId(agentSocket, streamReqId, {
      label: "stream terminal abnormal",
      onMatch: (data) => {
        const requestId = toRequestId(data.id);
        if (!requestId) {
          throw new Error("Missing rpc request id");
        }

        agentSocket?.emit(
          "rpc:response",
          encodePayloadFrame({
            jsonrpc: "2.0",
            id: requestId,
            result: {
              stream_id: streamId,
              rows: [{ n: 1 }],
            },
          }),
        );

        setTimeout(() => {
          agentSocket?.emit(
            "rpc:complete",
            encodePayloadFrame({
              stream_id: streamId,
              request_id: requestId,
              total_rows: 1,
              terminal_status: "aborted",
            }),
          );
        }, 80);
      },
    });

    const startedAtMs = Date.now();
    const responsePromise = request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        agentId: testAgentId,
        timeoutMs: 30_000,
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: streamReqId,
          params: {
            sql: "SELECT 1",
          },
        },
      });

    const [response] = await Promise.all([responsePromise, rpcHandled]);
    const elapsedMs = Date.now() - startedAtMs;

    expect(response.status).toBe(503);
    expect(response.body.code).toBe("SERVICE_UNAVAILABLE");
    expect(String(response.body.message)).toContain("terminal_status=aborted");
    expect(elapsedMs).toBeLessThan(5_000);
  });

  it("should fail fast when agent returns an invalid rpc:complete frame during REST stream materialization", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    const streamReqId = `rest-stream-invalid-complete-${Date.now()}`;
    const streamId = `sid-invalid-complete-${Date.now()}`;

    const rpcHandled = waitForRpcRequestId(agentSocket, streamReqId, {
      label: "invalid rpc:complete during stream",
      onMatch: (data) => {
        const requestId = toRequestId(data.id);
        if (!requestId) {
          throw new Error("Missing rpc request id");
        }

        agentSocket?.emit(
          "rpc:response",
          encodePayloadFrame({
            jsonrpc: "2.0",
            id: requestId,
            result: {
              stream_id: streamId,
              rows: [{ n: 1 }],
            },
          }),
        );

        setTimeout(() => {
          agentSocket?.emit("rpc:complete", {
            schemaVersion: "1.0",
            enc: "json",
            cmp: "none",
            contentType: "application/json",
            originalSize: 1,
            compressedSize: 1,
            payload: Buffer.from("{"),
            requestId,
          });
        }, 80);
      },
    });

    const startedAtMs = Date.now();
    const responsePromise = request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        agentId: testAgentId,
        timeoutMs: 30_000,
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: streamReqId,
          params: {
            sql: "SELECT 1",
          },
        },
      });

    const [response] = await Promise.all([responsePromise, rpcHandled]);
    const elapsedMs = Date.now() - startedAtMs;

    expect(response.status).toBe(503);
    expect(response.body.code).toBe("SERVICE_UNAVAILABLE");
    expect(String(response.body.message)).toContain("Failed to decode agent rpc:complete frame");
    expect(elapsedMs).toBeLessThan(5_000);
  });

  it("should fail fast when agent disconnects during REST SQL stream materialization", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    const streamReqId = `rest-stream-disc-${Date.now()}`;
    const streamId = `sid-${Date.now()}`;

    const rpcHandled = waitForRpcRequestId(agentSocket, streamReqId, {
      label: "disconnect during stream",
      onMatch: (data) => {
        const requestId = toRequestId(data.id);
        if (!requestId) {
          throw new Error("Missing rpc request id");
        }

        agentSocket?.emit(
          "rpc:response",
          encodePayloadFrame({
            jsonrpc: "2.0",
            id: requestId,
            result: {
              stream_id: streamId,
              rows: [{ n: 1 }],
            },
          }),
        );

        setTimeout(() => {
          agentSocket?.disconnect();
        }, 80);
      },
    });

    const startedAtMs = Date.now();
    const responsePromise = request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        agentId: testAgentId,
        timeoutMs: 30_000,
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: streamReqId,
          params: {
            sql: "SELECT 1",
          },
        },
      });

    const [response] = await Promise.all([responsePromise, rpcHandled]);
    const elapsedMs = Date.now() - startedAtMs;

    expect(response.status).toBe(503);
    expect(response.body.code).toBe("SERVICE_UNAVAILABLE");
    expect(elapsedMs).toBeLessThan(5_000);

    const readyAfterReconnect = waitForEvent<unknown>(agentSocket!, "connection:ready", 10_000);
    agentSocket!.connect();
    await readyAfterReconnect.then((rawPayload) => {
      const decoded = decodePayloadFrame(rawPayload);
      if (!decoded.ok) {
        throw new Error(`Failed to decode connection:ready: ${decoded.error.message}`);
      }
    });
    const capabilitiesPromise = waitForEvent<unknown>(agentSocket, "agent:capabilities");
    agentSocket!.emit(
      "agent:register",
      encodePayloadFrame({
        agentId: testAgentId,
        capabilities: {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        },
      }),
    );
    await capabilitiesPromise;
    if (env.socketAgentProtocolReadyGraceMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, env.socketAgentProtocolReadyGraceMs));
    }
  });

  it("should fail fast when agent disconnects while waiting for response", async () => {
    if (!agentSocket) {
      throw new Error("Agent socket not initialized");
    }

    const disconnectRequestId = `disconnect-fast-fail-${Date.now()}`;
    const rpcHandled = waitForRpcRequestId(agentSocket, disconnectRequestId, {
      label: "disconnect while waiting",
      onMatch: () => {
        agentSocket!.io.opts.reconnection = false;
        agentSocket?.disconnect();
      },
    });

    const startedAtMs = Date.now();
    const responsePromise = request(baseUrl)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        agentId: testAgentId,
        timeoutMs: 30_000,
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: disconnectRequestId,
          params: {
            sql: "SELECT pg_sleep(10)",
          },
        },
      });

    const [response] = await Promise.all([responsePromise, rpcHandled]);
    const elapsedMs = Date.now() - startedAtMs;

    expect(response.status).toBe(503);
    expect(elapsedMs).toBeLessThan(3_000);

    agentSocket!.io.opts.reconnection = true;
    const readyAfterReconnect = waitForEvent<unknown>(agentSocket!, "connection:ready", 10_000);
    agentSocket!.connect();
    await readyAfterReconnect.then((rawPayload) => {
      const decoded = decodePayloadFrame(rawPayload);
      if (!decoded.ok) {
        throw new Error(`Failed to decode connection:ready: ${decoded.error.message}`);
      }
    });
    const capabilitiesPromise = waitForEvent<unknown>(agentSocket, "agent:capabilities");
    agentSocket!.emit(
      "agent:register",
      encodePayloadFrame({
        agentId: testAgentId,
        capabilities: {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
        },
      }),
    );
    await capabilitiesPromise;
    if (env.socketAgentProtocolReadyGraceMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, env.socketAgentProtocolReadyGraceMs));
    }
  });
});
