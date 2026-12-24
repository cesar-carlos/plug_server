/**
 * H03 local contract v1. Management HTTP is opt-in (docs/api/management_grants.md).
 * Keep the existing execution contract separate from the management projection.
 */

import type { H03GrantAction } from "../../domain/management/grant_actions";

export const H03_CONTRACT_VERSION = "h03.management-grants.v1" as const;

export type H03GrantProfile = "client" | "owner" | "admin";

export type H03GrantActionV1 = H03GrantAction;

export type H03ErrorCode =
  | "GESTAO_AUTH_REQUIRED"
  | "GESTAO_FORBIDDEN"
  | "GESTAO_VALIDATION"
  | "GESTAO_VERSION_CONFLICT"
  | "GESTAO_LIMIT_EXCEEDED"
  | "GESTAO_UNAVAILABLE"
  | "GESTAO_OUTCOME_UNKNOWN";

export type H03HttpStatus = 400 | 401 | 403 | 404 | 409 | 429 | 503;

export interface H03ErroV1 {
  readonly code: H03ErrorCode;
  readonly httpStatus: H03HttpStatus;
  readonly supportId: string;
  readonly retry: false;
}

export interface H03VinculoGrantV1 {
  readonly grantId: string;
  readonly accountRef: string;
  readonly clientId: string | null;
  readonly revision: number;
  readonly agentIds: readonly string[];
  readonly actions: readonly H03GrantActionV1[];
  readonly newIds: boolean;
  readonly expiresAt: string | null;
}

export interface H03ConsentimentoV1 {
  readonly connectionId: string;
  readonly perfil: "cliente" | "gestao";
  readonly personaId: string | null;
  readonly selectedGrantIds: readonly string[];
  readonly grants: readonly H03VinculoGrantV1[];
}

export interface H03IssueReceiptV1 {
  readonly grantId: string;
  readonly proof: string;
  readonly grant: H03VinculoGrantV1;
}

export interface H03AuthorizeIntentV1 {
  readonly action: H03GrantActionV1;
  readonly clientId: string | null;
  readonly agentId: string | null;
  readonly agentIds?: readonly string[];
}

export interface H03ProjectionPageV1<T> {
  readonly items: readonly T[];
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
}

export interface H03PedidoMinimoV1 {
  readonly requestId: string;
  readonly agentId: string;
  readonly estado: "pending" | "approved" | "rejected" | "expired" | "revoked" | "unknown";
}

export const toH03VinculoGrantV1 = (input: H03VinculoGrantV1): H03VinculoGrantV1 => input;
export const toH03ConsentimentoV1 = (input: H03ConsentimentoV1): H03ConsentimentoV1 => input;
export type ManagementRequestCommand = { attemptId: string; agentId: string } & (
  | { action: "primeiro_pedido_selecionados" | "primeiro_pedido_novo_id" }
  | { action: "reenviar" | "reabrir"; requestId: string; expectedRevision: number }
);

export interface H03RequestReceiptV1 {
  readonly attemptId: string;
  readonly agentId: string;
  readonly estado: "pending" | "debounced" | "lost_response";
  readonly replayed: boolean;
}
