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
  async loginVersion(userId: string, id: string, proof: InstallationProof): Promise<number | null> {
    const row = await this.repo.read(id);
    if (!row?.installationVersion)
      return proof.installationId || proof.installationSecret ? null : 0;
    return row.userId === userId && matches(row, proof) ? row.installationVersion : null;
  }
  async assertCurrent(id: string, userId: string, version = 0): Promise<void> {
    const row = await this.repo.read(id);
    if ((row?.installationVersion ?? 0) !== version || (row && row.userId !== userId))
      throw invalidToken("Agent installation revoked");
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
  ): Promise<SessionLease | null> {
    const session = { agentId, userId, version, lease: randomUUID() };
    if (await this.repo.claim(session, takeover && version === 0)) return session;
    await this.assertCurrent(agentId, userId, version);
    return null;
  }
  renew(session: SessionLease): Promise<boolean> {
    return this.repo.renew(session);
  }
  async release(session: SessionLease): Promise<void> {
    try {
      await this.repo.release(session);
    } catch {
      logger.warn("agent_installation_release_failed", { agentId: session.agentId });
    }
  }
}
