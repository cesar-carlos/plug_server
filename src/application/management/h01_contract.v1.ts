/**
 * H01 local contract v1 — frozen examples from docs/features/gestao-plug-server/contratos.md.
 *
 * P00 swap point: when the hub publishes the official management OpenAPI/module
 * (`HUB_MANAGEMENT_REF` + generated types), replace imports of this file with
 * those generated adapters. Do not treat these shapes as the public REST
 * surface until P00 pins the bytes.
 */

export const H01_CONTRACT_VERSION = "h01.authority.v1" as const;

export type H01PrincipalType = "user" | "client";

export type H01ManagementProfile = "client" | "owner" | "admin";

export interface H01SessionAccountV1 {
  readonly principalType: H01PrincipalType;
  readonly principalId: string;
  readonly status: "pending" | "active" | "rejected" | "blocked";
  readonly role: "user" | "admin" | "client" | "agent";
  readonly authorityVersion: number;
  readonly credentialsVersion: number;
}

export interface H01ManagementGrantV1 {
  readonly id: string;
  readonly principalType: H01PrincipalType;
  readonly principalId: string;
  readonly profile: H01ManagementProfile;
  readonly origin: string;
  readonly proofHash: string;
  readonly actions: readonly string[];
  readonly agentIds: readonly string[] | null;
  readonly personaId: string | null;
  readonly authorityVersionAtIssue: number;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
}

export interface H01ManagementAttemptV1 {
  readonly attemptId: string;
  readonly principalType: H01PrincipalType;
  readonly principalId: string;
  readonly action: string;
  readonly requestId: string | null;
  readonly expectedRevision: number | null;
  readonly status: string;
}

export const toH01SessionAccountV1 = (input: H01SessionAccountV1): H01SessionAccountV1 => input;
