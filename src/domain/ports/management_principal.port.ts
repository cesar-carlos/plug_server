export type ManagementPrincipalStatus = "pending" | "active" | "rejected" | "blocked";

export type ManagementPrincipalRole = "user" | "admin" | "client" | "none";

export interface ManagementPrincipalSnapshot {
  readonly principalType: "user" | "client";
  readonly principalId: string;
  readonly status: ManagementPrincipalStatus;
  readonly role: ManagementPrincipalRole;
  readonly authorityVersion: number;
  readonly credentialsUpdatedAt: Date;
}

export interface IManagementPrincipalPort {
  read(
    principalType: "user" | "client",
    principalId: string,
  ): Promise<ManagementPrincipalSnapshot | null>;
}
