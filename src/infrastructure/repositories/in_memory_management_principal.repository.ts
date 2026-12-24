import type {
  IManagementPrincipalPort,
  ManagementPrincipalSnapshot,
} from "../../domain/ports/management_principal.port";

const keyOf = (type: "user" | "client", id: string): string => `${type}:${id}`;

export class InMemoryManagementPrincipalRepository implements IManagementPrincipalPort {
  private readonly store = new Map<string, ManagementPrincipalSnapshot>();

  put(snapshot: ManagementPrincipalSnapshot): void {
    this.store.set(keyOf(snapshot.principalType, snapshot.principalId), snapshot);
  }

  async read(
    principalType: "user" | "client",
    principalId: string,
  ): Promise<ManagementPrincipalSnapshot | null> {
    return this.store.get(keyOf(principalType, principalId)) ?? null;
  }
}
