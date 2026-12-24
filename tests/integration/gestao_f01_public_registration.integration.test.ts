import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../../src/app";
import { env } from "../../src/shared/config/env";
import { getTestNoopEmailSender, getTestRepositoryAccess } from "../../src/shared/di/container";
import { registerOwnerSession } from "./helpers/client_sessions";

const app = createApp();
const emailSender = getTestNoopEmailSender();
const repositories = getTestRepositoryAccess();

const unique = (label: string): string =>
  `${label}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

const withProductionPublicResponses = async <T>(run: () => Promise<T>): Promise<T> => {
  const previous = env.nodeEnv;
  const previousAsync = env.registrationEmailAsync;
  (env as { registrationEmailAsync: boolean }).registrationEmailAsync = false;
  (env as { nodeEnv: string }).nodeEnv = "production";
  try {
    return await run();
  } finally {
    (env as { nodeEnv: string }).nodeEnv = previous;
    (env as { registrationEmailAsync: boolean }).registrationEmailAsync = previousAsync;
  }
};

describe("F01 public User/Client registration (V14)", () => {
  it("returns 201 with poll token only in production and captures the owner e-mail", async () => {
    const owner = await registerOwnerSession(app, {
      suffix: unique("f01-prod-owner"),
      emailPrefix: "f01-owner",
    });
    const email = `${unique("f01-client")}@test.com`;
    const before = emailSender.clientRegistrationRequestsToOwner.length;

    const response = await withProductionPublicResponses(() =>
      request(app).post("/api/v1/client-auth/register").send({
        ownerEmail: owner.email,
        email,
        password: "ClientRegPwd1",
        name: "Filial",
        lastName: "Sul",
      }),
    );

    expect(response.status).toBe(201);
    expect(response.body.registrationPollToken).toEqual(expect.any(String));
    expect(response.body.approvalToken).toBeUndefined();
    expect(response.body.accessToken).toBeUndefined();
    expect(emailSender.clientRegistrationRequestsToOwner.length).toBe(before + 1);
    const captured = emailSender.clientRegistrationRequestsToOwner.at(-1);
    expect(captured?.ownerEmail).toBe(owner.email);
    expect(captured?.clientEmail).toBe(email);
    expect(captured?.approvalToken).toEqual(expect.any(String));
  });

  it("does not treat unknown poll status as a refusal and GET review JSON does not decide", async () => {
    const unknown = await request(app)
      .get("/api/v1/client-auth/registration/status")
      .query({ token: "missing-poll-token-f01-0123456789ab" });
    expect(unknown.status).toBe(200);
    expect(unknown.body.status).toBe("unknown");

    const owner = await registerOwnerSession(app, {
      suffix: unique("f01-review-owner"),
      emailPrefix: "f01-owner",
    });
    const email = `${unique("f01-review")}@test.com`;
    const registered = await request(app).post("/api/v1/client-auth/register").send({
      ownerEmail: owner.email,
      email,
      password: "ClientRegPwd1",
      name: "Review",
      lastName: "Json",
    });
    expect(registered.status).toBe(201);
    const pollToken = registered.body.registrationPollToken as string;
    const approvalToken = emailSender.clientRegistrationRequestsToOwner.at(-1)?.approvalToken;
    expect(approvalToken).toBeDefined();

    const review = await request(app)
      .get("/api/v1/client-auth/registration/review")
      .query({ token: approvalToken, format: "json" });
    expect(review.status).toBe(200);
    expect(review.body.kind).toBe("client_registration_review");
    expect(review.body.decisionEligible).toBe(true);
    expect(review.body.clientEmail).toBe(email);
    expect(review.headers["content-type"]).toMatch(/json/);

    const pending = await request(app)
      .get("/api/v1/client-auth/registration/status")
      .query({ token: pollToken });
    expect(pending.status).toBe(200);
    expect(pending.body.status).toBe("pending");
  });

  it("H033: POST reject consumes the code; replay is refused; GET review has no effect; no ClientAgentAccess", async () => {
    const owner = await registerOwnerSession(app, {
      suffix: unique("f01-h033-owner"),
      emailPrefix: "f01-owner",
    });
    const email = `${unique("f01-h033")}@test.com`;
    const password = "ClientRegPwd1";
    const registered = await request(app).post("/api/v1/client-auth/register").send({
      ownerEmail: owner.email,
      email,
      password,
      name: "Recusa",
      lastName: "H033",
    });
    expect(registered.status).toBe(201);
    expect(registered.body.registrationPollToken).toEqual(expect.any(String));
    const pollToken = registered.body.registrationPollToken as string;
    const approvalToken = emailSender.clientRegistrationRequestsToOwner.at(-1)?.approvalToken;
    if (typeof approvalToken !== "string") {
      throw new Error("expected captured approval token");
    }

    const reviewBefore = await request(app)
      .get("/api/v1/client-auth/registration/review")
      .query({ token: approvalToken, format: "json" });
    expect(reviewBefore.status).toBe(200);
    expect(reviewBefore.body.decisionEligible).toBe(true);
    const pending = await request(app)
      .get("/api/v1/client-auth/registration/status")
      .query({ token: pollToken });
    expect(pending.body.status).toBe("pending");

    const refused = await request(app)
      .post("/api/v1/client-auth/registration/reject")
      .send({ token: approvalToken, reason: "Fora do recorte" });
    expect(refused.status).toBe(200);

    const replayReject = await request(app)
      .post("/api/v1/client-auth/registration/reject")
      .send({ token: approvalToken });
    expect(replayReject.status).toBeGreaterThanOrEqual(400);
    const replayApprove = await request(app)
      .post("/api/v1/client-auth/registration/approve")
      .send({ token: approvalToken });
    expect(replayApprove.status).toBeGreaterThanOrEqual(400);

    const reviewAfter = await request(app)
      .get("/api/v1/client-auth/registration/review")
      .query({ token: approvalToken, format: "json" });
    expect(reviewAfter.status).toBe(200);
    expect(reviewAfter.body.decisionEligible).toBe(false);
    const rejectedPoll = await request(app)
      .get("/api/v1/client-auth/registration/status")
      .query({ token: pollToken });
    expect(rejectedPoll.body.status).toBe("rejected");

    const stored = await repositories.client.findByEmail(email);
    if (!stored) {
      throw new Error("expected persisted rejected client");
    }
    expect(stored.status).toBe("rejected");
    expect(await repositories.clientRegistrationApprovalToken.findById(approvalToken)).toBeNull();
    expect(await repositories.clientAgentAccess.listAgentIdsByClientId(stored.id)).toEqual([]);
    expect(await repositories.clientAgentAccessRequest.listByClientId(stored.id)).toEqual([]);

    const login = await request(app).post("/api/v1/client-auth/login").send({ email, password });
    expect(login.status).toBe(401);
    expect(login.body.accessToken).toBeUndefined();
  });

  it("consumes the approval code once; poll token never approves; cadastro does not grant agent access", async () => {
    const owner = await registerOwnerSession(app, {
      suffix: unique("f01-once-owner"),
      emailPrefix: "f01-owner",
    });
    const email = `${unique("f01-once")}@test.com`;
    const password = "ClientRegPwd1";
    const registered = await request(app).post("/api/v1/client-auth/register").send({
      ownerEmail: owner.email,
      email,
      password,
      name: "Once",
      lastName: "Client",
    });
    expect(registered.status).toBe(201);
    const pollToken = registered.body.registrationPollToken as string;
    const approvalToken = emailSender.clientRegistrationRequestsToOwner.at(-1)?.approvalToken;
    expect(approvalToken).toBeDefined();

    const pollApprove = await request(app)
      .post("/api/v1/client-auth/registration/approve")
      .send({ token: pollToken });
    expect(pollApprove.status).toBeGreaterThanOrEqual(400);

    const stillPending = await request(app)
      .get("/api/v1/client-auth/registration/status")
      .query({ token: pollToken });
    expect(stillPending.body.status).toBe("pending");

    const first = await request(app)
      .post("/api/v1/client-auth/registration/approve")
      .send({ token: approvalToken });
    expect(first.status).toBe(200);

    const second = await request(app)
      .post("/api/v1/client-auth/registration/approve")
      .send({ token: approvalToken });
    expect(second.status).toBeGreaterThanOrEqual(400);

    const approved = await request(app)
      .get("/api/v1/client-auth/registration/status")
      .query({ token: pollToken });
    expect(approved.body.status).toBe("approved");

    const login = await request(app).post("/api/v1/client-auth/login").send({ email, password });
    expect(login.status).toBe(200);
    const agents = await request(app)
      .get("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${login.body.accessToken as string}`);
    expect(agents.status).toBe(200);
    expect(agents.body.agents).toEqual([]);
    expect(agents.body.agentIds).toEqual([]);
    expect(agents.body.total).toBe(0);
  });

  it("returns generic 202 without poll token or existence leak", async () => {
    const owner = await registerOwnerSession(app, {
      suffix: unique("f01-dup-owner"),
      emailPrefix: "f01-owner",
    });
    const email = `${unique("f01-dup")}@test.com`;
    const first = await request(app).post("/api/v1/client-auth/register").send({
      ownerEmail: owner.email,
      email,
      password: "ClientRegPwd1",
      name: "Dup",
      lastName: "One",
    });
    expect(first.status).toBe(201);

    const second = await request(app).post("/api/v1/client-auth/register").send({
      ownerEmail: owner.email,
      email,
      password: "ClientRegPwd1",
      name: "Dup",
      lastName: "Two",
    });
    expect(second.status).toBe(202);
    expect(second.body.registrationPollToken).toBeUndefined();
    expect(second.body.approvalToken).toBeUndefined();
    expect(second.body.client).toBeUndefined();
    expect(second.body.message).toContain("eligible");
  });

  it("does not give the User requester an approval code in production", async () => {
    const email = `${unique("f01-user")}@test.com`;
    const before = emailSender.adminApprovalRequests.length;
    const response = await withProductionPublicResponses(() =>
      request(app).post("/api/v1/auth/register").send({
        email,
        password: "OwnerUserPwd1",
      }),
    );
    expect(response.status).toBe(201);
    expect(response.body.approvalToken).toBeUndefined();
    expect(response.body.user.role).toBe("user");
    expect(response.body.user.status).toBe("pending");
    expect(response.body.user.role).not.toBe("admin");
    expect(emailSender.adminApprovalRequests.length).toBe(before + 1);
    const captured = emailSender.adminApprovalRequests.at(-1);
    expect(captured?.userEmail).toBe(email);
    expect(captured?.reviewToken).toEqual(expect.any(String));

    const review = await request(app)
      .get("/api/v1/auth/registration/review")
      .query({ token: captured?.reviewToken, format: "json" });
    expect(review.status).toBe(200);
    expect(review.body.kind).toBe("user_registration_review");
    expect(review.body.decisionEligible).toBe(true);
    expect(review.body.email).toBe(email);
  });

  it("pin gap: User duplicate register remains 409, not generic 202", async () => {
    const email = `${unique("f01-user-dup")}@test.com`;
    const first = await request(app).post("/api/v1/auth/register").send({
      email,
      password: "OwnerUserPwd1",
    });
    expect(first.status).toBe(201);
    const second = await request(app).post("/api/v1/auth/register").send({
      email,
      password: "OwnerUserPwd1",
    });
    expect(second.status).toBe(409);
  });
});
