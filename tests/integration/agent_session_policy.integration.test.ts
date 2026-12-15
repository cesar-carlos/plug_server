import { prismaClient } from "../../src/infrastructure/database/prisma/client";
import { seedAgent, seedAgentBinding } from "./helpers/seed_agent";
import { randomBytes, randomUUID } from "node:crypto";

import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { io as ioClient } from "socket.io-client";

import { AGENT_REGISTER_SESSION_ACTIVE_MESSAGE } from "../../src/presentation/socket/hub/handshake/agent_register_error";
import { decodePayloadFrame, encodePayloadFrame } from "../../src/shared/utils/payload_frame";
import { createTestServer, type TestServerResult } from "../helpers/test_server";
import { approveRegistrationByToken } from "./helpers/approve_registration";

const registerApprovedUser = async (
  baseUrl: string,
  suffix: string,
): Promise<{ email: string; password: string }> => {
  const email = `agent-session-pol-${suffix}-${Date.now()}@test.com`;
  const password = "AgentSessionPol1";

  const registerResponse = await request(baseUrl).post("/api/v1/auth/register").send({
    email,
    password,
  });
  expect(registerResponse.status).toBe(201);
  await approveRegistrationByToken(baseUrl, registerResponse.body.approvalToken as string);

  return { email, password };
};

const connectAgent = (baseUrl: string, token: string): Promise<ReturnType<typeof ioClient>> =>
  new Promise<ReturnType<typeof ioClient>>((resolve, reject) => {
    const socket = ioClient(`${baseUrl}/agents`, {
      auth: { token },
      transports: ["websocket"],
    });
    socket.on("connection:ready", (rawPayload: unknown) => {
      const decoded = decodePayloadFrame(rawPayload);
      if (!decoded.ok) {
        reject(new Error(`Failed to decode connection:ready: ${decoded.error.message}`));
        return;
      }
      resolve(socket);
    });
    socket.on("connect_error", (error) => reject(error));
  });

const waitForEvent = <T>(
  socket: ReturnType<typeof ioClient>,
  eventName: string,
  timeoutMs = 6_000,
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

describe("Agent session policy (reject_active)", () => {
  let server: TestServerResult;
  let baseUrl = "";

  beforeAll(async () => {
    server = await createTestServer();
    baseUrl = server.getUrl();
  });

  afterAll(async () => {
    await server.close();
  });

  it.skipIf(process.env.CONTAINER_PERSISTENCE_MODE !== "prisma")(
    "retires only the proven stub after a document conflict, release and original registration",
    async () => {
      const user = await registerApprovedUser(baseUrl, "provisional");
      const original = randomUUID(),
        id = randomUUID(),
        secret = randomBytes(32).toString("hex");
      const owner = await request(baseUrl).post("/api/v1/auth/login").send(user).expect(200);
      const post = (path: string): request.Test => request(baseUrl).post("/api/v1/" + path);
      const login = (agentId: string, extra = {}): request.Test =>
        post("auth/agent-login").send({ ...user, agentId, ...extra });
      const first = await login(id, { provisionalSecret: secret }).expect(200);
      const attach = async (
        agentId: string,
        token: string,
      ): Promise<ReturnType<typeof ioClient>> => {
        const socket = await connectAgent(baseUrl, token);
        const ready = waitForEvent(socket, "agent:capabilities");
        socket.emit(
          "agent:register",
          encodePayloadFrame({
            agentId,
            capabilities: {
              protocols: ["jsonrpc-v2"],
              encodings: ["json"],
              compressions: ["none"],
              extensions: { protocolReadyAck: true },
            },
            timestamp: new Date().toISOString(),
          }),
        );
        await ready;
        return socket;
      };
      const old = await attach(id, first.body.accessToken);
      const stub = { agentId: id };
      const identity = await prismaClient.agentIdentity.findUniqueOrThrow({ where: stub });
      const document = "59261947000107";
      await seedAgent({ agentId: original, name: "Original", document, documentType: "cnpj" });
      await seedAgentBinding(identity.userId, original);
      const conflict = await request(baseUrl)
        .patch("/api/v1/agents/" + id + "/profile")
        .auth(first.body.accessToken, { type: "bearer" })
        .send({
          name: "Bad copy",
          document,
          documentType: "cnpj",
          expectedProfileVersion: 0,
          idempotencyKey: randomUUID(),
        })
        .expect(409);
      expect(conflict.body.code).toBe("AGENT_DOCUMENT_CONFLICT");
      expect(await prismaClient.agentProfileRevision.count({ where: stub })).toBe(0);
      expect(await prismaClient.agentProfileWriteIdempotency.count({ where: stub })).toBe(0);
      const proof = {
        installationId: randomUUID(),
        installationSecret: randomBytes(32).toString("hex"),
      };
      await post("agents/" + original + "/recover-installation")
        .auth(owner.body.accessToken, { type: "bearer" })
        .send({
          ...proof,
          password: user.password,
          expectedInstallationVersion: 0,
          provisional: { agentId: id, secret },
        })
        .expect(200);
      expect(await prismaClient.agent.count({ where: stub })).toBe(1);
      const current = await login(original, proof).expect(200);
      const socket = await attach(original, current.body.accessToken);
      try {
        expect(await prismaClient.agent.count({ where: stub })).toBe(1);
        old.disconnect();
        await expect
          .poll(() => prismaClient.agent.count({ where: stub }), { timeout: 5000 })
          .toBe(0);
        expect(
          await prismaClient.auditEvent.count({
            where: { ...stub, eventType: "agent.provisional.retired" },
          }),
        ).toBe(1);
        await login(id, { provisionalSecret: secret }).expect(403);
        await post("auth/refresh").send({ refreshToken: first.body.refreshToken }).expect(401);
        await expect(connectAgent(baseUrl, first.body.accessToken)).rejects.toThrow();
        await expect(
          prismaClient.agent.create({ data: { agentId: id, name: "Replay" } }),
        ).rejects.toThrow();
        expect(await prismaClient.agent.count({ where: { agentId: original, document } })).toBe(1);
      } finally {
        old.disconnect();
        socket.disconnect();
      }
    },
    30000,
  );
  it("blocks recovery online, rejects a socket opened before recovery and admits only the new installation", async () => {
    const user = await registerApprovedUser(baseUrl, "recovery");
    const agentId = randomUUID();
    const login = (proof = {}): request.Test =>
      request(baseUrl)
        .post("/api/v1/auth/agent-login")
        .send({ ...user, agentId, ...proof })
        .expect(200);
    const token = (await login()).body.accessToken;
    const jwt = (await request(baseUrl).post("/api/v1/auth/login").send(user).expect(200)).body
      .accessToken;
    const proof = {
      installationSecret: randomBytes(32).toString("hex"),
      installationId: randomUUID(),
    };
    const recover = (): request.Test =>
      request(baseUrl)
        .post("/api/v1/agents/" + agentId + "/recover-installation")
        .auth(jwt, { type: "bearer" })
        .send({ ...proof, password: user.password, expectedInstallationVersion: 0 });
    const frame = (): ReturnType<typeof encodePayloadFrame> =>
      encodePayloadFrame({
        agentId,
        capabilities: {
          protocols: ["jsonrpc-v2"],
          encodings: ["json"],
          compressions: ["none"],
          extensions: { protocolReadyAck: true },
        },
        timestamp: new Date().toISOString(),
      });
    const first = await connectAgent(baseUrl, token);
    const waiting = await connectAgent(baseUrl, token);
    try {
      const connected = waitForEvent(first, "agent:capabilities");
      first.emit("agent:register", frame());
      await connected;
      expect((await recover().expect(409)).body.code).toBe("SESSION_ACTIVE");
      first.disconnect();
      // Client disconnect does not await the server's asynchronous lease release.
      await expect
        .poll(
          async () => {
            const response = await recover();
            return response.status === 409 ? response.body.code : response.status;
          },
          { timeout: 3000, interval: 100 },
        )
        .toBe(200);
      const rejected = waitForEvent<{ reason: string }>(waiting, "agent:register_error");
      waiting.emit("agent:register", frame());
      expect((await rejected).reason).toBe("authentication_failed");
      await expect(connectAgent(baseUrl, token)).rejects.toThrow();
      const current = await connectAgent(baseUrl, (await login(proof)).body.accessToken);
      try {
        const ready = waitForEvent(current, "agent:capabilities");
        current.emit("agent:register", frame());
        await ready;
      } finally {
        current.disconnect();
      }
    } finally {
      first.disconnect();
      waiting.disconnect();
    }
  });

  it("second agent:register receives session_active while first socket stays connected", async () => {
    const user = await registerApprovedUser(baseUrl, "reject");
    const agentId = randomUUID();

    const agentLoginResponse = await request(baseUrl).post("/api/v1/auth/agent-login").send({
      email: user.email,
      password: user.password,
      agentId,
    });
    expect(agentLoginResponse.status).toBe(200);
    const token = agentLoginResponse.body.accessToken as string;

    const socketA = await connectAgent(baseUrl, token);
    try {
      const capabilitiesPromise = waitForEvent(socketA, "agent:capabilities");
      socketA.emit(
        "agent:register",
        encodePayloadFrame({
          agentId,
          capabilities: {
            protocols: ["jsonrpc-v2"],
            encodings: ["json"],
            compressions: ["none"],
            extensions: { protocolReadyAck: true },
          },
          timestamp: new Date().toISOString(),
        }),
      );
      await capabilitiesPromise;

      const socketB = await connectAgent(baseUrl, token);
      try {
        const errorPromise = waitForEvent<Record<string, unknown>>(socketB, "agent:register_error");
        socketB.emit(
          "agent:register",
          encodePayloadFrame({
            agentId,
            capabilities: {
              protocols: ["jsonrpc-v2"],
              encodings: ["json"],
              compressions: ["none"],
              extensions: { protocolReadyAck: true },
            },
            timestamp: new Date().toISOString(),
          }),
        );
        const err = await errorPromise;
        expect(err.reason).toBe("session_active");
        expect(err.code).toBe(-32014);
        expect(err.message).toBe(AGENT_REGISTER_SESSION_ACTIVE_MESSAGE);
        expect(err.details).toEqual({ code: "same_agent_session_active" });
      } finally {
        socketB.disconnect();
      }
    } finally {
      socketA.disconnect();
    }
  });
});
