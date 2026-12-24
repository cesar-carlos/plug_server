import request from "supertest";
import { io as ioClient } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestServer, type TestServerResult } from "../helpers/test_server";
import { registerOwnerAndClientSession } from "./helpers/client_sessions";
import { decodePayloadFrame } from "../../src/shared/utils/payload_frame";
import { socketEvents } from "../../src/shared/constants/socket_events";
import { isRecord } from "../../src/shared/utils/rpc_types";
import { resetClientSocketEventPublishIdempotencyStore } from "../../src/application/services/client_socket_event_idempotency_store";
import { resetClientSocketEventPublishIdempotencySerializationQueues } from "../../src/application/services/client_socket_event_publish_idempotency_serialization";

const connectConsumer = (baseUrl: string, token: string): Promise<ReturnType<typeof ioClient>> =>
  new Promise<ReturnType<typeof ioClient>>((resolve, reject) => {
    const socket = ioClient(`${baseUrl}/consumers`, {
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
  timeoutMs = 4_000,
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

const subscribe = async (
  socket: ReturnType<typeof ioClient>,
  eventName: string,
  requestId: string,
): Promise<void> => {
  const ackPromise = waitForEvent<{
    success: boolean;
    requestId: string;
    data?: { eventName: string; subscribed: boolean };
  }>(socket, socketEvents.socketEventSubscribed);
  socket.emit(socketEvents.socketEventSubscribe, { requestId, eventName });
  const ack = await ackPromise;
  expect(ack).toMatchObject({
    success: true,
    requestId,
    data: expect.objectContaining({ eventName, subscribed: true }),
  });
};

const decodeCustomEventFrame = (rawFrame: unknown): Record<string, unknown> => {
  const decoded = decodePayloadFrame(rawFrame);
  if (!decoded.ok || !isRecord(decoded.value.data)) {
    throw new Error("Invalid custom event PayloadFrame");
  }
  return decoded.value.data;
};

describe("F06 H071 REST socket events (V09 / V18 / V25)", () => {
  let server: TestServerResult;
  const sockets: ReturnType<typeof ioClient>[] = [];

  beforeAll(async () => {
    server = await createTestServer();
  });

  afterAll(async () => {
    for (const socket of sockets) {
      socket.disconnect();
    }
    resetClientSocketEventPublishIdempotencyStore();
    resetClientSocketEventPublishIdempotencySerializationQueues();
    await server.close();
  });

  it("emits JSON with zero local subscribers without claiming delivery", async () => {
    const session = await registerOwnerAndClientSession(server.httpServer, {
      suffix: "f06-zero",
    });
    const eventName = "client:custom.f06.zero";
    const response = await request(server.httpServer)
      .post("/api/v1/client/me/socket-events")
      .set("Authorization", `Bearer ${session.client.accessToken}`)
      .send({ eventName, payload: { status: "ready" } });

    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({
      success: true,
      eventName,
      recipients: 0,
    });
    expect(response.body.delivered).toBeUndefined();
    expect(response.body.ackedBy).toBeUndefined();
  });

  it("emits JSON to several in-process subscribers and skips a non-subscriber", async () => {
    const session = await registerOwnerAndClientSession(server.httpServer, {
      suffix: "f06-multi",
    });
    const eventName = "client:custom.f06.multi";
    const subscriberA = await connectConsumer(server.getUrl(), session.client.accessToken);
    const subscriberB = await connectConsumer(server.getUrl(), session.client.accessToken);
    const outsider = await connectConsumer(server.getUrl(), session.client.accessToken);
    sockets.push(subscriberA, subscriberB, outsider);
    await subscribe(subscriberA, eventName, "f06-a");
    await subscribe(subscriberB, eventName, "f06-b");

    const eventA = waitForEvent<unknown>(subscriberA, eventName);
    const eventB = waitForEvent<unknown>(subscriberB, eventName);
    const noOutsider = waitForEvent<unknown>(outsider, eventName, 250).then(
      () => {
        throw new Error("outsider received the event");
      },
      () => undefined,
    );

    const response = await request(server.httpServer)
      .post("/api/v1/client/me/socket-events")
      .set("Authorization", `Bearer ${session.client.accessToken}`)
      .send({ eventName, payload: { count: 2 } });

    expect(response.status).toBe(202);
    expect(response.body.recipients).toBe(2);
    expect(response.body.delivered).toBeUndefined();
    expect(decodeCustomEventFrame(await eventA).payload).toEqual({ count: 2 });
    expect(decodeCustomEventFrame(await eventB).payload).toEqual({ count: 2 });
    await noOutsider;
  });

  it("publishes multipart attachments as local emission only", async () => {
    const session = await registerOwnerAndClientSession(server.httpServer, {
      suffix: "f06-multipart",
    });
    const eventName = "client:custom.f06.file";
    const socket = await connectConsumer(server.getUrl(), session.client.accessToken);
    sockets.push(socket);
    await subscribe(socket, eventName, "f06-file");
    const eventPromise = waitForEvent<unknown>(socket, eventName);

    const response = await request(server.httpServer)
      .post("/api/v1/client/me/socket-events")
      .set("Authorization", `Bearer ${session.client.accessToken}`)
      .field("event", JSON.stringify({ eventName, payload: { documentId: "doc-1" } }))
      .attach("files", Buffer.from("hello"), {
        filename: "hello.txt",
        contentType: "text/plain",
      });

    expect(response.status).toBe(202);
    expect(response.body.recipients).toBe(1);
    expect(response.body.delivered).toBeUndefined();
    const payload = decodeCustomEventFrame(await eventPromise);
    expect(payload.payload).toEqual({ documentId: "doc-1" });
  });

  it("replays Idempotency-Key without a second emission and conflicts on a different body", async () => {
    const session = await registerOwnerAndClientSession(server.httpServer, {
      suffix: "f06-idem",
    });
    const eventName = "client:custom.f06.idem";
    const socket = await connectConsumer(server.getUrl(), session.client.accessToken);
    sockets.push(socket);
    await subscribe(socket, eventName, "f06-idem");
    const firstEvent = waitForEvent<unknown>(socket, eventName);

    const first = await request(server.httpServer)
      .post("/api/v1/client/me/socket-events")
      .set("Authorization", `Bearer ${session.client.accessToken}`)
      .set("Idempotency-Key", "f06-idem-1")
      .send({ eventName, payload: { n: 1 } });
    expect(first.status).toBe(202);
    expect(first.body.idempotentReplay).toBe(false);
    await firstEvent;

    const replay = await request(server.httpServer)
      .post("/api/v1/client/me/socket-events")
      .set("Authorization", `Bearer ${session.client.accessToken}`)
      .set("Idempotency-Key", "f06-idem-1")
      .send({ eventName, payload: { n: 1 } });
    expect(replay.status).toBe(202);
    expect(replay.body.eventId).toBe(first.body.eventId);
    expect(replay.body.idempotentReplay).toBe(true);

    const conflict = await request(server.httpServer)
      .post("/api/v1/client/me/socket-events")
      .set("Authorization", `Bearer ${session.client.accessToken}`)
      .set("Idempotency-Key", "f06-idem-1")
      .send({ eventName, payload: { n: 2 } });
    expect(conflict.status).toBe(409);
  });

  it("GET does not publish; owner token and oversized JSON are refused before effect", async () => {
    const session = await registerOwnerAndClientSession(server.httpServer, {
      suffix: "f06-v09",
    });
    const eventName = "client:custom.f06.guard";

    const get = await request(server.httpServer)
      .get("/api/v1/client/me/socket-events")
      .set("Authorization", `Bearer ${session.client.accessToken}`);
    expect(get.status).toBeGreaterThanOrEqual(400);

    const owner = await request(server.httpServer)
      .post("/api/v1/client/me/socket-events")
      .set("Authorization", `Bearer ${session.owner.accessToken}`)
      .send({ eventName, payload: { ok: true } });
    expect(owner.status).toBe(403);

    const oversized = await request(server.httpServer)
      .post("/api/v1/client/me/socket-events")
      .set("Authorization", `Bearer ${session.client.accessToken}`)
      .send({ eventName, payload: "x".repeat(512 * 1024 + 32) });
    expect(oversized.status).toBe(413);
    expect(oversized.body.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it.skip("V18 emission across two hub replicas (no two-replica fixture; skip ≠ pass)", () => {
    expect(process.env.GESTAO_F06_HUB_REPLICAS).toBe("2");
    expect.fail("two hub replicas are not available in this worktree");
  });
});
