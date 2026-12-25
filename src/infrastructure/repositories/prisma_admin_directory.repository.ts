import { randomBytes, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type {
  AdminDirectory,
  DirectoryActor,
  DirectoryPage,
  DirectoryQuery,
  AgentChange,
  RegistrationDecision,
} from "../../domain/ports/admin_directory.port";
import { conflict, forbidden } from "../../shared/errors/http_errors";
import { prismaClient } from "../database/prisma/client";
import { runPrismaTransactionWithRetry } from "../persistence/prisma_transaction_retry";
import {
  agentProjection,
  directoryAgent,
  registrationRevision,
  readDirectory,
} from "./admin_directory_queries";

type Transaction = Prisma.TransactionClient;
export function withAuthority<T>(
  actor: DirectoryActor,
  work: (tx: Transaction) => Promise<T>,
  readOnly = false,
): Promise<T> {
  return runPrismaTransactionWithRetry("admin_directory", () =>
    prismaClient.$transaction(
      async (tx) => {
        const found = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM users
 WHERE id=${actor.id} AND role='admin' AND status='active'
 AND authority_version=${actor.authorityVersion} AND credentials_updated_at=${new Date(actor.credentialsVersion)}
 FOR SHARE`;
        if (found.length !== 1) throw forbidden();
        return work(tx);
      },
      { isolationLevel: readOnly ? "RepeatableRead" : "ReadCommitted" },
    ),
  );
}

function audit(actor: DirectoryActor, eventType: string): Prisma.AuditEventCreateInput {
  return {
    id: randomUUID(),
    actorUserId: actor.id,
    actorRole: "admin",
    direction: "control",
    eventType,
    ...(actor.requestId ? { requestId: actor.requestId } : {}),
  };
}

async function retireLinks(tx: Transaction, agentId: string): Promise<readonly string[]> {
  await tx.clientAgentAccessRequest.updateMany({
    where: { agentId, status: { in: ["pending", "approved"] } },
    data: {
      status: "revoked",
      revision: { increment: 1 },
      decidedAt: new Date(),
      decisionReason: null,
    },
  });
  await tx.clientAgentAccessApprovalToken.deleteMany({ where: { request: { agentId } } });
  const removed = await tx.$queryRaw<
    { clientId: string }[]
  >`DELETE FROM client_agent_accesses WHERE agent_id=${agentId} RETURNING client_id AS "clientId"`;
  return removed.map((link) => link.clientId);
}

async function changeInstallation(
  tx: Transaction,
  actor: DirectoryActor,
  change: AgentChange,
): Promise<readonly string[]> {
  const { agentId } = change;
  const stale = (): ReturnType<typeof conflict> =>
    conflict("Installation changed, connected or ineligible");
  // Claim, recovery, request creation and transfer serialize on the installation row.
  const locks = await tx.$queryRaw<{ id: string }[]>`SELECT agent_id AS id FROM agent_identities
 WHERE agent_id=${agentId} AND (session_until IS NULL OR session_until<=clock_timestamp()) FOR UPDATE`;
  if (locks.length !== 1) throw stale();
  await tx.$queryRaw`SELECT agent_id FROM agents WHERE agent_id=${agentId} FOR UPDATE`;
  const agent = await tx.agent.findUnique({ where: { agentId }, select: agentProjection });
  const ownerId = agent?.agentIdentities[0]?.userId;
  if (
    !agent ||
    !ownerId ||
    agent.status !== "inactive" ||
    directoryAgent(agent).revision !== change.revision
  )
    throw stale();
  const nextId = change.kind === "transfer" ? change.newOwnerId : ownerId;
  if (change.kind === "transfer" && ownerId === nextId) throw stale();
  const owners = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM users WHERE id=${nextId} AND status='active' FOR SHARE`;
  if (owners.length !== 1) throw stale();

  if (change.kind === "reactivate") {
    await tx.agent.update({ where: { agentId }, data: { status: "active" } });
    await tx.auditEvent.create({ data: { ...audit(actor, "agent.reactivated"), agentId } });
    return [];
  }
  const revoked = await retireLinks(tx, agentId);
  // Require recovery under the new account after an explicit, separate reactivation.
  await tx.agentIdentity.update({
    where: { agentId },
    data: {
      userId: nextId,
      installationVersion: { increment: 1 },
      // An unissued verifier preserves the non-legacy database constraint.
      installationId: randomUUID(),
      installationHash: randomBytes(32).toString("hex"),
      sessionLease: null,
      sessionUntil: null,
      cleanupId: null,
      cleanupHash: null,
      provisionalHash: null,
    },
  });
  await tx.agent.update({ where: { agentId }, data: { lastLoginUserId: null } });
  await tx.auditEvent.create({
    data: {
      ...audit(actor, "agent.transferred"),
      agentId,
      payloadJson: { previousOwnerId: ownerId, ownerId: nextId, revoked: revoked.length },
    },
  });
  return revoked;
}

export class PrismaAdminDirectory implements AdminDirectory {
  list(actor: DirectoryActor, query: DirectoryQuery): Promise<DirectoryPage> {
    return withAuthority(actor, (tx) => readDirectory(tx, query), true);
  }
  change(actor: DirectoryActor, input: AgentChange): Promise<readonly string[]> {
    return withAuthority(actor, (tx) => changeInstallation(tx, actor, input));
  }
  decide(actor: DirectoryActor, input: RegistrationDecision): Promise<{ email: string }> {
    return withAuthority(actor, async (tx) => {
      const { userId } = input;
      const stale = (): ReturnType<typeof conflict> =>
        conflict("Registration changed, expired or already decided");
      // Same lock order as the concurrent email decision.
      const [token] = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM registration_approval_tokens WHERE user_id=${userId} FOR UPDATE`;
      if (!token) throw stale();
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, authorityVersion: true },
      });
      if (!user || registrationRevision(userId, user.authorityVersion, token.id) !== input.revision)
        throw stale();
      const status = input.decision === "approve" ? "active" : "rejected";
      const updated = await tx.user.updateMany({
        where: {
          id: userId,
          role: "user",
          status: "pending",
          authorityVersion: user.authorityVersion,
        },
        data: { status },
      });
      if (updated.count !== 1) throw stale();
      const consumed =
        await tx.$executeRaw`DELETE FROM registration_approval_tokens WHERE user_id=${userId} AND id=${token.id} AND expires_at>clock_timestamp()`;
      if (consumed !== 1) throw stale();
      await tx.auditEvent.create({
        data: {
          ...audit(
            actor,
            input.decision === "approve"
              ? "user.registration.approved"
              : "user.registration.rejected",
          ),
          payloadJson: { userId },
        },
      });
      return { email: user.email };
    });
  }
}
