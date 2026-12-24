import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Agent } from "../../../../src/domain/entities/agent.entity";
import { Client } from "../../../../src/domain/entities/client.entity";
import { User } from "../../../../src/domain/entities/user.entity";
import { ClientAgentAccessCycleService } from "../../../../src/application/services/client_agent_access_cycle.service";
import { ClientAgentAccessDecisionService } from "../../../../src/application/services/client_agent_access_decision.service";
import { ClientAgentAccessRequestService } from "../../../../src/application/services/client_agent_access_request.service";
import { InMemoryAgentIdentityRepository } from "../../../../src/infrastructure/repositories/in_memory_agent_identity.repository";
import { InMemoryAgentRepository } from "../../../../src/infrastructure/repositories/in_memory_agent.repository";
import { InMemoryClientAgentAccessApprovalTokenRepository } from "../../../../src/infrastructure/repositories/in_memory_client_agent_access_approval_token.repository";
import { InMemoryClientAgentAccessRepository } from "../../../../src/infrastructure/repositories/in_memory_client_agent_access.repository";
import { InMemoryClientAgentAccessRequestRepository } from "../../../../src/infrastructure/repositories/in_memory_client_agent_access_request.repository";
import { InMemoryClientRepository } from "../../../../src/infrastructure/repositories/in_memory_client.repository";
import { InMemoryManagementAttemptRepository } from "../../../../src/infrastructure/repositories/in_memory_management_attempt.repository";
import { InMemoryManagementNotificationIntentRepository } from "../../../../src/infrastructure/repositories/in_memory_management_grant.repository";
import { InMemoryUserRepository } from "../../../../src/infrastructure/repositories/in_memory_user.repository";
import { InMemoryClientAgentAccessApprovalTxn } from "../../../../src/infrastructure/persistence/in_memory_client_agent_access_approval_txn";
import { SequentialPendingClientAgentAccessWriter } from "../../../../src/infrastructure/persistence/sequential_pending_client_agent_access.writer";
import { env } from "../../../../src/shared/config/env";
import type { IEmailSender } from "../../../../src/domain/ports/email_sender.port";

class FakeEmailSender implements IEmailSender {
  ownerAccessRequests: Array<{ token: string; agentId: string }> = [];
  approved: string[] = [];
  rejected: string[] = [];

  async sendAdminApprovalRequest(): Promise<void> {}
  async sendUserPendingRegistration(): Promise<void> {}
  async sendUserApproved(): Promise<void> {}
  async sendUserRejected(): Promise<void> {}
  async sendClientAccessRequestToOwner(params: {
    readonly ownerEmail: string;
    readonly clientEmail: string;
    readonly clientName: string;
    readonly clientLastName: string;
    readonly agentId: string;
    readonly approvalToken: string;
  }): Promise<void> {
    this.ownerAccessRequests.push({ token: params.approvalToken, agentId: params.agentId });
  }
  async sendClientAccessApproved(params: {
    readonly clientEmail: string;
    readonly agentId: string;
  }): Promise<void> {
    this.approved.push(params.agentId);
  }
  async sendClientAccessRejected(params: {
    readonly clientEmail: string;
    readonly agentId: string;
    readonly reason?: string;
  }): Promise<void> {
    this.rejected.push(params.agentId);
  }
  async sendClientRegistrationRequestToOwner(): Promise<void> {}
  async sendClientRegistrationApproved(): Promise<void> {}
  async sendClientRegistrationRejected(): Promise<void> {}
  async sendClientPasswordRecovery(): Promise<void> {}
}

describe("H02 client agent access cycle", () => {
  const ownerUserId = randomUUID();
  const otherOwnerId = randomUUID();
  const clientId = randomUUID();
  const agentId = randomUUID();

  let identityRepository: InMemoryAgentIdentityRepository;
  let requestRepository: InMemoryClientAgentAccessRequestRepository;
  let tokenRepository: InMemoryClientAgentAccessApprovalTokenRepository;
  let emailSender: FakeEmailSender;
  let requestService: ClientAgentAccessRequestService;
  let decisionService: ClientAgentAccessDecisionService;
  let cycle: ClientAgentAccessCycleService;
  let previousDebounce: number;

  beforeEach(async () => {
    previousDebounce = env.clientAgentAccessRequestEmailDebounceMs;
    (
      env as { clientAgentAccessRequestEmailDebounceMs: number }
    ).clientAgentAccessRequestEmailDebounceMs = 60_000;

    const userRepository = new InMemoryUserRepository();
    const clientRepository = new InMemoryClientRepository();
    const agentRepository = new InMemoryAgentRepository();
    identityRepository = new InMemoryAgentIdentityRepository();
    const accessRepository = new InMemoryClientAgentAccessRepository();
    requestRepository = new InMemoryClientAgentAccessRequestRepository();
    tokenRepository = new InMemoryClientAgentAccessApprovalTokenRepository({
      findRequestById: (id) => requestRepository.findById(id),
      findClientById: (id) => clientRepository.findById(id),
      findAgentById: (id) => agentRepository.findById(id),
    });
    const intentRepository = new InMemoryManagementNotificationIntentRepository();
    const attemptRepository = new InMemoryManagementAttemptRepository();
    emailSender = new FakeEmailSender();
    const pendingWriter = new SequentialPendingClientAgentAccessWriter(
      requestRepository,
      tokenRepository,
      attemptRepository,
      intentRepository,
    );
    const approvalTxn = new InMemoryClientAgentAccessApprovalTxn(
      requestRepository,
      accessRepository,
      tokenRepository,
      intentRepository,
    );
    requestService = new ClientAgentAccessRequestService(
      agentRepository,
      identityRepository,
      clientRepository,
      userRepository,
      accessRepository,
      requestRepository,
      tokenRepository,
      emailSender,
      pendingWriter,
      undefined,
      approvalTxn,
    );
    decisionService = new ClientAgentAccessDecisionService(
      agentRepository,
      identityRepository,
      clientRepository,
      accessRepository,
      requestRepository,
      tokenRepository,
      emailSender,
      approvalTxn,
    );
    cycle = new ClientAgentAccessCycleService(requestService, decisionService, attemptRepository);

    await userRepository.save(
      User.create({
        id: ownerUserId,
        email: "owner@example.com",
        passwordHash: "hash",
        role: "user",
        status: "active",
      }),
    );
    await userRepository.save(
      User.create({
        id: otherOwnerId,
        email: "other-owner@example.com",
        passwordHash: "hash",
        role: "user",
        status: "active",
      }),
    );
    await clientRepository.save(
      Client.create({
        id: clientId,
        userId: ownerUserId,
        email: "client@example.com",
        passwordHash: "hash",
        name: "Filial",
        lastName: "Sul",
        status: "active",
      }),
    );
    await agentRepository.save(Agent.create({ agentId, name: "Vendas" }));
    await identityRepository.bindIfUnbound(agentId, ownerUserId);
  });

  afterEach(() => {
    (
      env as { clientAgentAccessRequestEmailDebounceMs: number }
    ).clientAgentAccessRequestEmailDebounceMs = previousDebounce;
  });

  it("keeps a single pending pair and debounces a repeated first send (V04)", async () => {
    const first = await requestService.requestAccess(clientId, [agentId]);
    expect(first.ok).toBe(true);
    if (!first.ok) {
      return;
    }
    expect(first.value.newRequests).toEqual([agentId]);
    expect(emailSender.ownerAccessRequests).toHaveLength(1);

    const second = await requestService.requestAccess(clientId, [agentId]);
    expect(second.ok).toBe(true);
    if (!second.ok) {
      return;
    }
    expect(second.value.debounced).toEqual([agentId]);
    expect(emailSender.ownerAccessRequests).toHaveLength(1);
    const stored = await requestRepository.findByClientAndAgent(clientId, agentId);
    expect(stored?.revision).toBe(1);
    const pair = await cycle.readPair({ clientId, agentId, viewer: "client" });
    expect(pair?.estado).toBe("pending");
    expect(pair?.eligibleActions).toEqual(["acompanhar", "reenviar"]);
  });

  it("does not expire a new round when an old public link is consulted (V05)", async () => {
    const created = await requestService.requestAccess(clientId, [agentId]);
    expect(created.ok).toBe(true);
    const oldToken = emailSender.ownerAccessRequests[0]?.token;
    expect(oldToken).toBeTruthy();
    const pending = await requestRepository.findByClientAndAgent(clientId, agentId);
    expect(pending).not.toBeNull();

    const old = await tokenRepository.findById(oldToken!);
    expect(old).not.toBeNull();
    await tokenRepository.save({
      ...old!,
      expiresAt: new Date(Date.now() - 1000),
    });
    const expiredStatus = await decisionService.getRequestStatusByToken(oldToken!);
    expect(expiredStatus.ok).toBe(true);
    if (expiredStatus.ok) {
      expect(expiredStatus.value.status).toBe("expired");
    }

    (
      env as { clientAgentAccessRequestEmailDebounceMs: number }
    ).clientAgentAccessRequestEmailDebounceMs = 0;
    const reopened = await requestService.requestAccess(clientId, [agentId]);
    expect(reopened.ok).toBe(true);
    const current = await requestRepository.findByClientAndAgent(clientId, agentId);
    expect(current?.revision).toBe(2);
    expect(current?.status).toBe("pending");
    const newRoundId = current!.roundId;

    const status = await decisionService.getRequestStatusByToken(oldToken!);
    expect(status.ok).toBe(true);
    if (status.ok) {
      expect(status.value.status).toBe("expired");
    }
    const after = await requestRepository.findByClientAndAgent(clientId, agentId);
    expect(after?.status).toBe("pending");
    expect(after?.roundId).toBe(newRoundId);

    const link = await cycle.readPublicReview(oldToken!);
    expect(link?.currentRound).toBe(false);
    expect(link?.tokenStatus).toBe("expired");

    const staleApprove = await decisionService.approveByOwner(ownerUserId, pending!.id);
    expect(staleApprove.ok).toBe(false);
    if (!staleApprove.ok) {
      expect(staleApprove.error.code).toBe("CONFLICT");
    }

    const staleTokenApprove = await decisionService.approveByToken(oldToken!);
    expect(staleTokenApprove.ok).toBe(false);
    if (!staleTokenApprove.ok) {
      expect(staleTokenApprove.error.code).toBe("CONFLICT");
    }
    const stillPending = await requestRepository.findByClientAndAgent(clientId, agentId);
    expect(stillPending?.status).toBe("pending");
    expect(stillPending?.roundId).toBe(newRoundId);
  });

  it("rejects a simultaneous opposite decision on the same round (V05)", async () => {
    await requestService.requestAccess(clientId, [agentId]);
    const stored = await requestRepository.findByClientAndAgent(clientId, agentId);
    const approved = await decisionService.approveByOwner(ownerUserId, stored!.id, {
      expectedRevision: stored!.revision,
    });
    expect(approved.ok).toBe(true);
    const rejected = await decisionService.rejectByOwner(ownerUserId, stored!.id, "no", {
      expectedRevision: stored!.revision,
    });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.error.code).toBe("CONFLICT");
    }
    const after = await requestRepository.findByClientAndAgent(clientId, agentId);
    expect(after?.status).toBe("approved");
    expect(emailSender.rejected).toHaveLength(0);
    expect(emailSender.approved).toHaveLength(1);
  });

  it("conflicts when the previous owner decides after ownership changes (V05/V22)", async () => {
    await requestService.requestAccess(clientId, [agentId]);
    const stored = await requestRepository.findByClientAndAgent(clientId, agentId);
    identityRepository.clear();
    await identityRepository.bindIfUnbound(agentId, otherOwnerId);

    const denied = await decisionService.approveByOwner(ownerUserId, stored!.id);
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.error.code).toBe("AGENT_ACCESS_DENIED");
    }
    const after = await requestRepository.findByClientAndAgent(clientId, agentId);
    expect(after?.status).toBe("pending");
    expect(emailSender.approved).toHaveLength(0);

    const comprovante = await cycle.decide({
      attemptId: randomUUID(),
      requestId: stored!.id,
      expectedRevision: stored!.revision,
      action: "approve",
      actorUserId: ownerUserId,
    });
    expect(comprovante.ok).toBe(true);
    if (comprovante.ok) {
      expect(comprovante.value.estado).toBe("forbidden");
      expect(comprovante.value.nextAction).toBe("nenhuma");
    }
  });

  it("returns a conferir comprovante for a lost response without repeating the effect (V05)", async () => {
    await requestService.requestAccess(clientId, [agentId]);
    const stored = await requestRepository.findByClientAndAgent(clientId, agentId);
    const attemptId = randomUUID();
    const first = await cycle.decide({
      attemptId,
      requestId: stored!.id,
      expectedRevision: stored!.revision,
      action: "approve",
      actorUserId: ownerUserId,
    });
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.value.estado).toBe("approved");
    }
    const second = await cycle.decide({
      attemptId,
      requestId: stored!.id,
      expectedRevision: stored!.revision,
      action: "approve",
      actorUserId: ownerUserId,
    });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.value.estado).toBe("lost_response");
      expect(second.value.nextAction).toBe("conferir");
    }
    expect(emailSender.approved).toHaveLength(1);
    const conferir = await cycle.readAttempt(attemptId);
    expect(conferir?.estado).toBe("lost_response");
  });
});
