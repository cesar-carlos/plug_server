import { randomUUID } from "node:crypto";
import request from "supertest";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { prismaClient } from "../../../src/infrastructure/database/prisma/client";
import { env } from "../../../src/shared/config/env";
import { decodePayloadFrame, encodePayloadFrame } from "../../../src/shared/utils/payload_frame";
import { registerOwnerAndClientSession, type RegisteredOwnerSession } from "./client_sessions";
import { trackPrismaTestPrincipal } from "../../helpers/prisma_test_principal_cleanup";

export const connectAgent = (baseUrl: string, token: string): Promise<ClientSocket> =>
  new Promise<ClientSocket>((resolve, reject) => {
    const socket = ioClient(`${baseUrl}/agents`, {
      auth: { token },
      transports: ["websocket"],
      forceNew: true,
      reconnection: false,
    });
    socket.on("connection:ready", (rawPayload: unknown) => {
      const decoded = decodePayloadFrame(rawPayload);
      if (!decoded.ok) {
        socket.disconnect();
        reject(new Error(`Failed to decode connection:ready: ${decoded.error.message}`));
        return;
      }
      resolve(socket);
    });
    socket.once("connect_error", (error) => {
      socket.disconnect();
      reject(error);
    });
  });

export const waitForEvent = <T>(
  socket: ClientSocket,
  eventName: string,
  timeoutMs = 8_000,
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

export const emitRegistration = (socket: ClientSocket, agentId: string): void => {
  socket.emit(
    "agent:register",
    encodePayloadFrame({
      agentId,
      capabilities: {
        extensions: { sourceDiscovery: 1, sourceIdentity: 1, sourceSchema: 1 },
        protocols: ["jsonrpc-v2"],
        encodings: ["json"],
        compressions: ["none"],
      },
      timestamp: new Date().toISOString(),
    }),
  );
};
export const registerAgentAndWaitReady = async (
  socket: ClientSocket,
  agentId: string,
): Promise<void> => {
  const capabilitiesPromise = waitForEvent<unknown>(socket, "agent:capabilities");
  emitRegistration(socket, agentId);
  await capabilitiesPromise;
  if (env.socketAgentProtocolReadyGraceMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, env.socketAgentProtocolReadyGraceMs));
  }
};

interface RelayAgentFixture {
  readonly owner: RegisteredOwnerSession;
  readonly ownerAccessToken: string;
  readonly agentId: string;
  readonly agentAccessToken: string;
  readonly clientId: string;
  readonly clientAccessToken: string;
}

export const seedRelayAgentFixture = async (
  hubBaseUrl: string,
  suffix: string,
): Promise<RelayAgentFixture> => {
  const session = await registerOwnerAndClientSession(hubBaseUrl, { suffix });
  const agentId = randomUUID();

  await prismaClient.agent.create({
    data: {
      agentId,
      name: `Relay Multi-Replica Agent ${suffix}`,
      status: "active",
    },
  });
  trackPrismaTestPrincipal({ agentId });
  await prismaClient.agentIdentity.create({
    data: {
      agentId,
      userId: session.owner.userId,
    },
  });

  await prismaClient.clientAgentAccess.create({
    data: {
      clientId: session.client.clientId,
      agentId,
      approvedAt: new Date(),
    },
  });

  const agentLoginRes = await request(hubBaseUrl).post("/api/v1/auth/agent-login").send({
    email: session.owner.email,
    password: session.owner.password,
    agentId,
  });
  if (agentLoginRes.status !== 200) {
    throw new Error(`agent-login failed: ${agentLoginRes.status}`);
  }

  return {
    agentId,
    owner: session.owner,
    ownerAccessToken: session.owner.accessToken,
    agentAccessToken: agentLoginRes.body.accessToken as string,
    clientId: session.client.clientId,
    clientAccessToken: session.client.accessToken,
  };
};
