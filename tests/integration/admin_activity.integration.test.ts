import { randomUUID } from "node:crypto";
import request from "supertest";
import { it, expect } from "vitest";
import { createApp } from "../../src/app";
import { env } from "../../src/shared/config/env";
import { prismaClient as db } from "../../src/infrastructure/database/prisma/client";
import { seedAdminUser } from "./helpers/seed_agent";
const app = createApp();
const url = "/api/v1/admin/activity/";
it("guards global activity and validates searches", async () => {
  await request(app)
    .get(url + "audit")
    .expect(401);
  await request(app)
    .post(url + "devices/" + randomUUID() + "/revoke")
    .expect(401);
  const admin = await seedAdminUser(app, {
    email: randomUUID() + "@example.test",
    password: "Admin1234",
  });
  const auth = "Bearer " + admin.accessToken;
  await request(app)
    .get(url + "devices?search=invalid")
    .set("Authorization", auth)
    .expect(400);
  await request(app)
    .get(url + "audit?pageSize=999")
    .set("Authorization", auth)
    .expect(400);
  if (env.persistenceMode === "memory")
    await request(app)
      .get(url + "devices")
      .set("Authorization", auth)
      .expect(503);
});
const isolated =
  env.nodeEnv === "test" &&
  env.persistenceMode === "prisma" &&
  env.emailSenderMode === "noop" &&
  new URL(env.databaseUrl).hostname === "127.0.0.1" &&
  new URL(env.databaseUrl).pathname === "/admin_directory_test";
it.runIf(isolated)(
  "projects no credentials and rejects stale subscriptions before atomic revocation",
  async () => {
    const admin = await seedAdminUser(app, {
      email: randomUUID() + "@example.test",
      password: "Admin1234",
    });
    const auth = "Bearer " + admin.accessToken;
    const installationId = randomUUID(),
      clientId = randomUUID();
    const row = await db.pwaSubscription.create({
      data: {
        installationId,
        clientId,
        endpoint: "https://push.invalid/" + installationId,
        p256dh: "private-key",
        auth: "redacted",
      },
    });
    const job = await db.pwaDelivery.create({
      data: { id: randomUUID(), installationId, clientId, eventId: randomUUID(), type: "test" },
    });
    const response = await request(app)
      .get(url + "devices?search=" + clientId)
      .set("Authorization", auth)
      .expect(200);
    expect(response.body.data.items).toEqual([
      {
        id: installationId,
        ownerId: clientId,
        label: clientId,
        status: "subscribed",
        revision: row.updatedAt.toISOString(),
      },
    ]);
    const revoke = (revision: string): request.Test =>
      request(app)
        .post(url + "devices/" + installationId + "/revoke")
        .set("Authorization", auth)
        .send({ clientId, revision });
    await revoke(new Date(0).toISOString()).expect(409);
    await revoke(row.updatedAt.toISOString()).expect(204);
    await revoke(row.updatedAt.toISOString()).expect(409);
    expect((await db.pwaDelivery.findUniqueOrThrow({ where: { id: job.id } })).done).toBe(true);
    const events = await request(app)
      .get(url + "audit?search=admin.pwa.revoked")
      .set("Authorization", auth)
      .expect(200);
    expect(events.body.data.items.length).toBeGreaterThan(0);
    expect(events.text).not.toContain("payloadJson");
    expect(events.text).not.toContain(installationId);
  },
);
