import { randomUUID } from "node:crypto";
import type {
  IAgentInstallationRepository,
  RotateInstallation,
  InstallationState,
  SessionLease,
} from "../../domain/repositories/agent_installation.repository.interface";
import { prismaClient } from "../database/prisma/client";

// The same identity row serializes registration and recovery across hub replicas.
// Use the database clock so clock skew between replicas cannot extend a lease.
export class PrismaAgentInstallationRepository implements IAgentInstallationRepository {
  async retired(id: string): Promise<boolean> {
    return Boolean(
      await prismaClient.retiredAgentId.findUnique({ where: { agentId: id.toLowerCase() } }),
    );
  }
  async seedProvisional(agentId: string, userId: string, hash: string): Promise<void> {
    await prismaClient.$transaction(async (tx) => {
      const created = await tx.agent.createMany({
        data: [{ agentId, name: "Agent " + agentId, lastLoginUserId: userId }],
        skipDuplicates: true,
      });
      if (created.count === 1)
        await tx.agentIdentity.create({ data: { agentId, userId, provisionalHash: hash } });
    });
  }
  read(agentId: string): Promise<InstallationState | null> {
    return prismaClient.agentIdentity.findUnique({
      where: { agentId },
      select: {
        userId: true,
        installationVersion: true,
        installationId: true,
        installationHash: true,
        provisionalHash: true,
      },
    });
  }
  async versions(agentIds: readonly string[]): Promise<Map<string, number>> {
    const rows = await prismaClient.agentIdentity.findMany({
      where: { agentId: { in: [...agentIds] } },
      select: { agentId: true, installationVersion: true },
    });
    return new Map(rows.map((row) => [row.agentId, row.installationVersion]));
  }
  async rotate(input: RotateInstallation): Promise<boolean> {
    const {
      agentId,
      userId,
      installationId,
      installationHash,
      expectedInstallationVersion,
      credentialsUpdatedAt,
    } = input;
    return prismaClient.$transaction(async (tx) => {
      const proof = input.provisional;
      const origin =
        proof &&
        (await tx.agentIdentity.findFirst({
          where: {
            agentId: proof.agentId,
            userId,
            installationVersion: 0,
            provisionalHash: proof.hash,
          },
          select: { agentId: true },
        }));
      const count = await tx.$executeRaw`
        UPDATE agent_identities SET installation_version=installation_version+1,
          installation_id=${installationId}::uuid, installation_hash=${installationHash},
          provisional_hash=NULL,
          cleanup_id=${origin?.agentId ?? null},cleanup_hash=${origin ? proof?.hash : null},
          session_lease=NULL, session_until=NULL, updated_at=CURRENT_TIMESTAMP
        WHERE agent_id=${agentId} AND user_id=${userId} AND installation_version=${expectedInstallationVersion}
        AND (session_until IS NULL OR session_until <= clock_timestamp())
        AND EXISTS (SELECT 1 FROM agents WHERE agent_id=${agentId} AND status='active')
        AND EXISTS (SELECT 1 FROM users WHERE id=${userId} AND status='active' AND credentials_updated_at=${credentialsUpdatedAt})`;
      if (count !== 1) return false;
      await tx.auditEvent.create({
        data: {
          id: randomUUID(),
          actorUserId: userId,
          agentId,
          eventType: "agent.installation.recovered",
          direction: "control",
          payloadJson: { installationVersion: expectedInstallationVersion + 1 },
        },
      });
      return true;
    });
  }
  async claim(s: SessionLease, allowLegacyTakeover: boolean, proof?: string): Promise<boolean> {
    const count = await prismaClient.$executeRaw`
      UPDATE agent_identities SET provisional_hash=CASE WHEN session_lease IS NULL AND provisional_hash=${proof ?? null} THEN provisional_hash ELSE NULL END, session_lease=${s.lease}::uuid,session_until=clock_timestamp()+interval '60 seconds'
      WHERE agent_id=${s.agentId} AND user_id=${s.userId} AND installation_version=${s.version}
      AND (session_until IS NULL OR session_until <= clock_timestamp() OR (installation_version=0 AND ${allowLegacyTakeover}))`;
    return count === 1;
  }
  async renew(s: SessionLease): Promise<boolean> {
    const count = await prismaClient.$executeRaw`
      UPDATE agent_identities SET session_until=clock_timestamp()+interval '60 seconds'
      WHERE agent_id=${s.agentId} AND session_lease=${s.lease}::uuid AND installation_version=${s.version} AND session_until>clock_timestamp()`;
    return count === 1;
  }
  async takeCleanup(s: SessionLease): Promise<{ id: string; hash: string } | null> {
    const row = await prismaClient.agentIdentity.findUnique({
      where: { agentId: s.agentId },
      select: { cleanupId: true, cleanupHash: true },
    });
    if (!row?.cleanupId || !row.cleanupHash) return null;
    const taken = await prismaClient.$executeRaw`
      UPDATE agent_identities SET cleanup_id=NULL,cleanup_hash=NULL WHERE agent_id=${s.agentId} AND user_id=${s.userId}
      AND installation_version=${s.version} AND session_lease=${s.lease}::uuid AND session_until>clock_timestamp()
      AND cleanup_id=${row.cleanupId} AND cleanup_hash=${row.cleanupHash} AND updated_at>clock_timestamp()-interval '10 minutes'`;
    return taken === 1 ? { id: row.cleanupId, hash: row.cleanupHash } : null;
  }
  async retire(s: SessionLease, id: string, hash: string): Promise<boolean> {
    if (!s.version || id === s.agentId) return false;
    return prismaClient.$transaction(async (tx) => {
      // Lock parent before reading dependants. FK insertions wait for this transaction.
      const locked = await tx.$queryRaw<
        { agent_id: string }[]
      >`SELECT agent_id FROM agents WHERE agent_id=${id} FOR UPDATE`;
      if (locked.length !== 1) return false;
      const live = await tx.$queryRaw<{ agent_id: string }[]>`SELECT agent_id FROM agent_identities
        WHERE agent_id=${s.agentId} AND user_id=${s.userId} AND installation_version=${s.version}
        AND session_lease=${s.lease}::uuid AND session_until>clock_timestamp()
        AND EXISTS (SELECT 1 FROM agents WHERE agent_id=${s.agentId} AND status='active' AND document IS NOT NULL)
        AND EXISTS (SELECT 1 FROM users WHERE id=${s.userId} AND status='active') FOR UPDATE`;
      if (!live.length) return false;
      const stub = await tx.agent.findFirst({
        where: {
          agentId: id,
          status: "active",
          name: "Agent " + id,
          lastLoginUserId: s.userId,
          profileVersion: 0,
          profileUpdatedAt: null,
          document: null,
          documentType: null,
          tradeName: null,
          phone: null,
          mobile: null,
          email: null,
          street: null,
          number: null,
          district: null,
          postalCode: null,
          city: null,
          state: null,
          notes: null,
          clientAccesses: { none: {} },
          clientAccessRequests: { none: {} },
          profileRevisions: { none: {} },
          profileWriteIdempotencies: { none: {} },
          autoUpdateDiagnostics: { none: {} },
        },
        select: { agentId: true },
      });
      if (!stub || (await tx.bridgeLatencyTrace.count({ where: { agentId: id } }))) return false;
      const removed = await tx.agentIdentity.deleteMany({
        where: {
          agentId: id,
          userId: s.userId,
          installationVersion: 0,
          provisionalHash: hash,
          sessionLease: null,
          sessionUntil: null,
          cleanupId: null,
        },
      });
      if (!removed.count) return false;
      await tx.retiredAgentId.create({ data: { agentId: id } });
      await tx.agent.delete({ where: { agentId: id } });
      await tx.auditEvent.create({
        data: {
          id: randomUUID(),
          actorUserId: s.userId,
          agentId: id,
          eventType: "agent.provisional.retired",
          direction: "control",
          payloadJson: { originalAgentId: s.agentId, installationVersion: s.version },
        },
      });
      return true;
    });
  }
  async release(s: SessionLease, used = false): Promise<void> {
    await prismaClient.$executeRaw`
      UPDATE agent_identities SET provisional_hash=CASE WHEN ${used} THEN NULL ELSE provisional_hash END, session_lease=NULL, session_until=NULL
      WHERE agent_id=${s.agentId} AND session_lease=${s.lease}::uuid`;
  }
}
