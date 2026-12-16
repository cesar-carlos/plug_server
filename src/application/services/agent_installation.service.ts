import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type {
  IAgentInstallationRepository,
  InstallationState,
  SessionLease,
} from "../../domain/repositories/agent_installation.repository.interface";
import type { IAgentIdentityRepository } from "../../domain/repositories/agent_identity.repository.interface";
import type { IAgentRepository } from "../../domain/repositories/agent.repository.interface";
import type { IPasswordHasher } from "../../domain/ports/password_hasher.port";
import type { User } from "../../domain/entities/user.entity";
import { forbidden, invalidToken } from "../../shared/errors/http_errors";
import { AppError } from "../../shared/errors/app_error";
import { logger } from "../../shared/utils/logger";

export type InstallationProof = {
  installationId?: string | undefined;
  installationSecret?: string | undefined;
};
type Recovery = {
  provisional?: { agentId: string; secret: string } | undefined;
  installationId: string;
  installationSecret: string;
  password: string;
  expectedInstallationVersion: number;
};
const digest = (secret: string): string => createHash("sha256").update(secret).digest("hex");
const matches = (row: InstallationState, proof: InstallationProof): boolean =>
  Boolean(
    row.installationId === proof.installationId &&
    row.installationHash &&
    proof.installationSecret &&
    timingSafeEqual(
      Buffer.from(row.installationHash),
      Buffer.from(digest(proof.installationSecret)),
    ),
  );
const active = (): AppError =>
  new AppError("Agent session is active", { statusCode: 409, code: "SESSION_ACTIVE" });
const changed = (): AppError =>
  new AppError("Installation changed. Reload the list.", {
    statusCode: 409,
    code: "INSTALLATION_CHANGED",
  });

export class AgentInstallationService {
  constructor(
    private readonly repo: IAgentInstallationRepository,
    private readonly owners: IAgentIdentityRepository,
    private readonly agents: IAgentRepository,
    private readonly hasher: IPasswordHasher,
    private readonly connected: (ids: readonly string[]) => Promise<ReadonlySet<string>>,
  ) {}
  get supportsProvisionalCleanup(): boolean {
    return Boolean(this.repo.retire);
  }
  async seedProvisional(id: string, userId: string, hash: string): Promise<void> {
    if (!/^[a-f0-9]{64}$/.test(hash)) return;
    await this.repo.seedProvisional?.(id, userId, hash);
  }
  async cleanup(s: SessionLease, busy: (id: string) => boolean): Promise<string | null> {
    if (!s.version || !this.repo.retire) return null;
    const candidate = await this.repo.takeCleanup?.(s);
    if (!candidate || candidate.id === s.agentId) return null;
    const { id, hash } = candidate;
    // A graceful disconnect may still be releasing its DB lease.
    for (const delay of [0, 150, 500]) {
      if (delay) await new Promise<void>((resolve) => setTimeout(resolve, delay));
      if (busy(id)) return null;
      if ((await this.connected([id])).has(id)) continue;
      if (!busy(id) && (await this.repo.retire(s, id, hash))) return id;
    }
    return null;
  }
  async loginVersion(userId: string, id: string, proof: InstallationProof): Promise<number | null> {
    const row = await this.repo.read(id);
    if (!row && (await this.repo.retired?.(id))) return null;
    if (!row?.installationVersion)
      return proof.installationId || proof.installationSecret ? null : 0;
    return row.userId === userId && matches(row, proof) ? row.installationVersion : null;
  }
  async assertCurrent(
    id: string,
    userId: string,
    version = 0,
    refreshProof?: string,
  ): Promise<string | undefined> {
    const row = await this.repo.read(id);
    if (!row && (await this.repo.retired?.(id))) throw invalidToken("Agent retired");
    if ((row?.installationVersion ?? 0) !== version || (row && row.userId !== userId))
      throw invalidToken("Agent installation revoked");
    // A signed refresh may continue an existing proof, never recover one from the ID alone.
    return version === 0 && refreshProof && row?.provisionalHash === refreshProof
      ? refreshProof
      : undefined;
  }
  versions(ids: readonly string[]): Promise<Map<string, number>> {
    return this.repo.versions(ids);
  }
  async recover(
    owner: User,
    agentId: string,
    input: Recovery,
  ): Promise<{ agentId: string; installationId: string; installationVersion: number }> {
    const { installationId, expectedInstallationVersion: version } = input;
    if (
      owner.status !== "active" ||
      !(await this.hasher.compare(input.password, owner.passwordHash)) ||
      !(await this.owners.hasAccess(owner.id, agentId)) ||
      (await this.agents.findById(agentId))?.status !== "active"
    )
      throw forbidden("Active agent ownership and password required");
    const result = { agentId, installationId, installationVersion: version + 1 };
    const row = await this.repo.read(agentId);
    if (row && row.userId !== owner.id) throw forbidden();
    if (row?.installationVersion === version + 1 && matches(row, input)) return result;
    if ((row?.installationVersion ?? 0) !== version || row?.installationId === installationId)
      throw changed();
    if ((await this.connected([agentId])).has(agentId)) throw active();
    const updated = await this.repo.rotate({
      agentId,
      userId: owner.id,
      installationId,
      installationHash: digest(input.installationSecret),
      ...(input.provisional && input.provisional.agentId !== agentId
        ? {
            provisional: {
              agentId: input.provisional.agentId,
              hash: digest(input.provisional.secret),
            },
          }
        : {}),
      expectedInstallationVersion: version,
      credentialsUpdatedAt: owner.credentialsUpdatedAt,
    });
    if (!updated) {
      const latest = await this.repo.read(agentId);
      if (
        latest?.userId === owner.id &&
        latest.installationVersion === version + 1 &&
        matches(latest, input)
      )
        return result;
      if ((latest?.installationVersion ?? 0) !== version) throw changed();
      throw active();
    }
    logger.info("agent_installation_recovered", {
      agentId,
      userId: owner.id,
      installationVersion: version + 1,
    });
    return result;
  }
  async claim(
    agentId: string,
    userId: string,
    version: number,
    takeover: boolean,
    proof?: string,
  ): Promise<SessionLease | null> {
    const session = { agentId, userId, version, lease: randomUUID() };
    if (await this.repo.claim(session, takeover && version === 0, proof)) return session;
    await this.assertCurrent(agentId, userId, version);
    return null;
  }
  renew(session: SessionLease): Promise<boolean> {
    return this.repo.renew(session);
  }
  async release(session: SessionLease, used = false): Promise<void> {
    try {
      await this.repo.release(session, used);
    } catch {
      logger.warn("agent_installation_release_failed", { agentId: session.agentId });
    }
  }
}
