/**
 * H02 local contract v1 — frozen shapes from P00
 * `docs/features/gestao-plug-server/interfaces.md` and
 * `contracts/gestao/examples/access-*.json`.
 *
 * P00 swap point: when `HUB_MANAGEMENT_REF` pins official hub types, replace
 * imports of this file. These shapes are the typed return for M03/W01; they
 * are not a new public REST surface until P00 mounts it.
 */

import type { AccessPedidoAcao, AccessPedidoEstado } from "../../domain/management/access_cycle";

export const H02_CONTRACT_VERSION = "h02.access-cycle.v1" as const;

export type H02PedidoEstado = AccessPedidoEstado;
export type H02PedidoAcao = AccessPedidoAcao;

export type H02ComprovanteEstado = H02PedidoEstado | "conflict" | "forbidden" | "lost_response";

export type H02ErrorCode =
  | "GESTAO_AUTH_REQUIRED"
  | "GESTAO_FORBIDDEN"
  | "GESTAO_VALIDATION"
  | "GESTAO_VERSION_CONFLICT"
  | "GESTAO_LIMIT_EXCEEDED"
  | "GESTAO_UNAVAILABLE"
  | "GESTAO_OUTCOME_UNKNOWN";

export type H02HttpStatus = 400 | 401 | 403 | 404 | 409 | 429 | 503;

export interface H02ErroV1 {
  readonly code: H02ErrorCode;
  readonly httpStatus: H02HttpStatus;
  readonly supportId: string;
  readonly retry: false;
}

export interface H02PedidoV1 {
  readonly requestId: string;
  readonly roundId: string;
  readonly revision: number;
  readonly clientId: string;
  readonly agentId: string;
  readonly estado: H02PedidoEstado;
  readonly eligibleActions: readonly H02PedidoAcao[];
  readonly retryAfter: string | null;
}

export interface H02DecisaoV1 {
  readonly attemptId: string;
  readonly requestId: string;
  readonly expectedRevision: number;
  readonly action: "approve" | "reject";
  readonly actorUserId: string;
}

export interface H02ComprovanteV1 {
  readonly attemptId: string;
  readonly requestId: string | null;
  readonly revision: number | null;
  readonly estado: H02ComprovanteEstado;
  readonly nextAction: H02PedidoAcao;
  readonly supportId: string;
}

export interface H02PublicLinkViewV1 {
  readonly requestId: string | null;
  readonly roundId: string | null;
  readonly revision: number | null;
  readonly currentRound: boolean;
  readonly estado: H02PedidoEstado | "forbidden";
  readonly tokenStatus: "pending" | "expired" | "superseded" | "missing";
  readonly clientEmail: string;
  readonly clientName: string;
  readonly agentId: string;
  readonly agentName?: string;
  readonly eligibleActions: readonly H02PedidoAcao[];
}

export const toH02PedidoV1 = (input: H02PedidoV1): H02PedidoV1 => input;
export const toH02ComprovanteV1 = (input: H02ComprovanteV1): H02ComprovanteV1 => input;
