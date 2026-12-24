import { createHash, randomUUID } from "node:crypto";

import { ClientAgentAccessRequest } from "../entities/client_agent_access_request.entity";
import type { ClientAgentAccessRequestStatus } from "../entities/client_agent_access_request.entity";

export type AccessPedidoEstado =
  "absent" | "pending" | "approved" | "rejected" | "expired" | "revoked" | "unknown";

export type AccessPedidoAcao =
  "solicitar" | "acompanhar" | "reenviar" | "reabrir" | "decidir" | "conferir" | "nenhuma";

export type AccessRequestRefResolution =
  | { readonly ok: true; readonly request: ClientAgentAccessRequest }
  | { readonly ok: false; readonly reason: "not_found" | "conflict" };

/**
 * Legacy routes that only receive `requestId` must prove the round.
 * `publicRef` is the immutable round handle. Filling a missing revision with
 * the newest row is forbidden.
 */
export const resolveLegacyAccessRequestId = (input: {
  readonly requestId: string;
  readonly byId: ClientAgentAccessRequest | null;
  readonly byPublicRef: ClientAgentAccessRequest | null;
  readonly expectedRevision?: number;
}): AccessRequestRefResolution => {
  if (input.byPublicRef) {
    return { ok: true, request: input.byPublicRef };
  }
  if (!input.byId) {
    return { ok: false, reason: "not_found" };
  }
  // Official versioned decide proves the round by revision. A requestId-only
  // caller must present the immutable publicRef of this round.
  if (input.expectedRevision !== undefined) {
    return { ok: true, request: input.byId };
  }
  if (input.byId.publicRef === input.requestId) {
    return { ok: true, request: input.byId };
  }
  return { ok: false, reason: "conflict" };
};

export const openNewAccessRound = (
  existing: ClientAgentAccessRequest,
  options: {
    readonly retryCount: number;
    readonly requestedAt?: Date;
  },
): ClientAgentAccessRequest => {
  const now = options.requestedAt ?? new Date();
  const roundId = randomUUID();
  return new ClientAgentAccessRequest({
    id: existing.id,
    clientId: existing.clientId,
    agentId: existing.agentId,
    status: "pending",
    retryCount: options.retryCount,
    revision: existing.revision + 1,
    roundId,
    publicRef: roundId,
    requestedAt: now,
    createdAt: existing.createdAt,
    updatedAt: now,
  });
};

export const managementContentHash = (value: unknown): string =>
  createHash("sha256").update(stableStringify(value)).digest("hex");

const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
};

export const pedidoEstadoFromRequest = (
  status: ClientAgentAccessRequestStatus,
  hasAccess: boolean,
): AccessPedidoEstado => {
  if (status === "approved" && !hasAccess) {
    return "revoked";
  }
  return status;
};

export const eligibleActionsForPedido = (input: {
  readonly estado: AccessPedidoEstado;
  readonly viewer: "client" | "owner";
  readonly debounced: boolean;
}): readonly AccessPedidoAcao[] => {
  if (input.estado === "absent") {
    return input.viewer === "client" ? ["solicitar"] : ["nenhuma"];
  }
  if (input.estado === "pending") {
    if (input.viewer === "owner") {
      return ["decidir", "conferir"];
    }
    return input.debounced ? ["acompanhar"] : ["acompanhar", "reenviar"];
  }
  if (input.estado === "approved") {
    return ["conferir"];
  }
  if (input.estado === "rejected" || input.estado === "expired") {
    return input.viewer === "client" ? ["reabrir", "conferir"] : ["conferir"];
  }
  if (input.estado === "revoked") {
    return ["nenhuma"];
  }
  return ["conferir"];
};

export const tokenMatchesCurrentRound = (
  tokenRoundId: string | undefined,
  requestRoundId: string,
): boolean => tokenRoundId !== undefined && tokenRoundId === requestRoundId;

/** Sweep/query expiry may mutate only the pending row of the selected round. */
export const selectedRoundStillPending = (
  selected: { readonly requestId: string; readonly roundId: string },
  current: { readonly id: string; readonly roundId: string; readonly status: string },
): boolean =>
  current.id === selected.requestId &&
  current.roundId === selected.roundId &&
  current.status === "pending";
