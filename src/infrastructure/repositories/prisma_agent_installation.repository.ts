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
  read(agentId: string): Promise<InstallationState | null> {
    return prismaClient.agentIdentity.findUnique({
      where: { agentId },
      select: {
        userId: true,
        installationVersion: true,
        installationId: true,
        installationHash: true,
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
      const count = await tx.$executeRaw`
        UPDATE agent_identities SET installation_version=installation_version+1,
          installation_id=${installationId}::uuid, installation_hash=${installationHash},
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
  async claim(s: SessionLease, allowLegacyTakeover: boolean): Promise<boolean> {
    const count = await prismaClient.$executeRaw`
      UPDATE agent_identities SET session_lease=${s.lease}::uuid,session_until=clock_timestamp()+interval '60 seconds'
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
  async release(s: SessionLease): Promise<void> {
    await prismaClient.$executeRaw`
      UPDATE agent_identities SET session_lease=NULL, session_until=NULL
      WHERE agent_id=${s.agentId} AND session_lease=${s.lease}::uuid`;
  }
}
