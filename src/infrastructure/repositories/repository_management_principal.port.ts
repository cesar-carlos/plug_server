import type { IClientRepository } from "../../domain/repositories/client.repository.interface";
import type { IUserRepository } from "../../domain/repositories/user.repository.interface";
import type {
  IManagementPrincipalPort,
  ManagementPrincipalSnapshot,
} from "../../domain/ports/management_principal.port";

const authorityVersionOf = (value: object): number =>
  "authorityVersion" in value && typeof value.authorityVersion === "number"
    ? value.authorityVersion
    : 1;

/**
 * Reads live account status for H03 revalidation.
 * `authorityVersion` comes from the H01 fence when present; otherwise 1.
 */
export class RepositoryManagementPrincipalPort implements IManagementPrincipalPort {
  constructor(
    private readonly users: IUserRepository,
    private readonly clients: IClientRepository,
  ) {}

  async read(
    principalType: "user" | "client",
    principalId: string,
  ): Promise<ManagementPrincipalSnapshot | null> {
    if (principalType === "user") {
      const snap = await this.users.findActiveSnapshotById(principalId);
      if (!snap) {
        return null;
      }
      return {
        principalType: "user",
        principalId: snap.id,
        status: snap.status,
        role: snap.role === "admin" ? "admin" : "user",
        authorityVersion: authorityVersionOf(snap),
        credentialsUpdatedAt: snap.credentialsUpdatedAt,
      };
    }
    const snap = await this.clients.findActiveSnapshotById(principalId);
    if (!snap) {
      return null;
    }
    return {
      principalType: "client",
      principalId: snap.id,
      status: snap.status,
      role: "client",
      authorityVersion: authorityVersionOf(snap),
      credentialsUpdatedAt: snap.credentialsUpdatedAt,
    };
  }
}
