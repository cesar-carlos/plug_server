import { z } from "zod";
import { agentCommandBodySchema } from "../../../shared/validators/agent_command";
import type { ServerTimingsEnvelope } from "../../../application/services/server_timings_envelope";
import { env } from "../../../shared/config/env";
import type { PayloadFrameCompressionPreference } from "../../../shared/utils/payload_frame";
import {
  decodePayloadFrameAsync,
  encodePayloadFrameBridge,
  encodePayloadFrameHotPath,
  isPayloadFrameEnvelope,
  payloadFrameEncodeOptionsFromPreference,
  type PayloadFrameEnvelope,
} from "../../../shared/utils/payload_frame";
import { isRecord, toRequestId } from "../../../shared/utils/rpc_types";
import { logger } from "../../../shared/utils/logger";

export const AGENTS_COMMAND_LEGACY_COMPAT_REMOVE_AFTER = "2026-09-30";

const agentsCommandLegacyCompatRemovalInstant = (): number =>
  Date.parse(`${AGENTS_COMMAND_LEGACY_COMPAT_REMOVE_AFTER}T23:59:59.999Z`);

/**
 * Boot warning when the documented removal date for `SOCKET_AGENTS_COMMAND_COMPAT_MODE=raw_json`
 * has passed. Per `governance.mdc` exception tracking.
 */
export const warnIfAgentsCommandLegacyCompatExpired = (
  nowMs: number = Date.now(),
  compatMode: typeof env.socketAgentsCommandCompatMode = env.socketAgentsCommandCompatMode,
): void => {
  if (compatMode !== "raw_json" || nowMs <= agentsCommandLegacyCompatRemovalInstant()) {
    return;
  }

  logger.warn("agents_command_legacy_compat_past_removal_date", {
    removeAfter: AGENTS_COMMAND_LEGACY_COMPAT_REMOVE_AFTER,
    compatMode,
    remediation:
      "Delete raw_json compat in agents_command_wire.ts and remove SOCKET_AGENTS_COMMAND_COMPAT_MODE from env/docs.",
  });
};

// Opaque client correlation only. Never use this id to route or authorize an RPC.
const clientRequestIdLimit = 128;
const clientRequestIdSchema = z
  .string()
  .min(1)
  .max(clientRequestIdLimit)
  .refine((value) => value.trim().length > 0);
export const socketCommandBodySchema = z.preprocess(
  (raw) => {
    // Older Node copies a long RPC id into both envelope ids. Remove this adapter
    // once those clients stop duplicating ids beyond the optional echo limit.
    if (
      isRecord(raw) &&
      typeof raw.clientRequestId === "string" &&
      raw.clientRequestId.length > clientRequestIdLimit &&
      raw.requestId === raw.clientRequestId &&
      isRecord(raw.command) &&
      raw.command.id === raw.clientRequestId
    ) {
      return { ...raw, clientRequestId: undefined };
    }
    return raw;
  },
  agentCommandBodySchema.safeExtend({
    clientRequestId: clientRequestIdSchema.optional(),
  }),
);

export const validClientCorrelation = (body: unknown): { readonly clientRequestId?: string } => {
  if (!isRecord(body) || body.clientRequestId === undefined) return {};
  const parsed = clientRequestIdSchema.safeParse(body.clientRequestId);
  return parsed.success ? { clientRequestId: parsed.data } : {};
};

export type AgentsCommandResponsePayload =
  | {
      success: true;
      clientRequestId?: string;
      requestId: string;
      response: unknown;
      streamId?: string;
      retryAfterSeconds?: number;
      /**
       * Opt-in per-phase latency snapshot. Present only when the consumer
       * sent `requestServerTimings: true` on the request body. See
       * `application/services/server_timings_envelope.ts`.
       */
      serverTimings?: ServerTimingsEnvelope;
    }
  | {
      success: false;
      clientRequestId?: string;
      requestId?: string;
      error: {
        code: string;
        message: string;
        statusCode?: number;
        retryAfterMs?: number;
        details?: Readonly<Record<string, string | number | boolean | null>>;
      };
      /** Opt-in per-phase latency snapshot — emitted on failure when available. */
      serverTimings?: ServerTimingsEnvelope;
    };

export type DecodeAgentsCommandInboundResult =
  { readonly ok: true; readonly data: unknown } | { readonly ok: false; readonly message: string };

/**
 * Inbound `/consumers` `agents:command` accepts plain JSON (legacy) and `PayloadFrame`
 * during the migration window. Outbound wire format is controlled separately by
 * `SOCKET_AGENTS_COMMAND_COMPAT_MODE`.
 */
export const decodeAgentsCommandInboundPayload = async (
  rawPayload: unknown,
): Promise<DecodeAgentsCommandInboundResult> => {
  if (isPayloadFrameEnvelope(rawPayload)) {
    const decoded = await decodePayloadFrameAsync(rawPayload);
    if (!decoded.ok) {
      return { ok: false, message: decoded.error.message };
    }
    if (!isRecord(decoded.value.data)) {
      return { ok: false, message: "agents:command PayloadFrame body must be an object" };
    }
    return { ok: true, data: decoded.value.data };
  }

  if (isRecord(rawPayload)) {
    return { ok: true, data: rawPayload };
  }

  return { ok: false, message: "agents:command payload must be an object or PayloadFrame" };
};

export type AgentsCommandWireEncodeOptions = {
  readonly clientRequestId?: string;
  readonly requestId?: string;
  readonly payloadFrameCompression?: PayloadFrameCompressionPreference;
};

const resolveAgentsCommandRequestId = (
  payload: Record<string, unknown>,
  explicitRequestId?: string,
): string | undefined => {
  if (explicitRequestId !== undefined && explicitRequestId !== "") {
    return explicitRequestId;
  }
  const fromPayload = toRequestId(payload.request_id);
  return fromPayload ?? undefined;
};

/**
 * Transitional compatibility shim for outbound `agents:command_response`.
 * Default/current mode is `PayloadFrame`; `raw_json` exists only for narrow, time-boxed migrations.
 * Large gzip-eligible bodies use async zlib so encoding does not block the event loop.
 */
export const buildAgentsCommandResponseForWire = async (
  payload: AgentsCommandResponsePayload,
  options?: AgentsCommandWireEncodeOptions,
): Promise<AgentsCommandResponsePayload | PayloadFrameEnvelope> => {
  if (options?.clientRequestId !== undefined)
    payload = { ...payload, clientRequestId: options.clientRequestId };
  if (env.socketAgentsCommandCompatMode === "raw_json") {
    return payload;
  }

  const requestId =
    options?.requestId ??
    ("requestId" in payload && typeof payload.requestId === "string"
      ? payload.requestId
      : undefined);

  return encodePayloadFrameBridge(payload, {
    ...payloadFrameEncodeOptionsFromPreference(options?.payloadFrameCompression),
    ...(requestId !== undefined ? { requestId } : {}),
    omitTraceId: true,
  });
};

/** Hot-path encoder for high-frequency stream events (no gzip on the event loop). */
export const buildAgentsCommandStreamEventForWire = (
  payload: Record<string, unknown>,
  options?: Pick<AgentsCommandWireEncodeOptions, "requestId">,
): Record<string, unknown> | PayloadFrameEnvelope => {
  if (env.socketAgentsCommandCompatMode === "raw_json") {
    return payload;
  }

  const requestId = resolveAgentsCommandRequestId(payload, options?.requestId);
  return encodePayloadFrameHotPath(payload, {
    ...(requestId !== undefined ? { requestId } : {}),
  });
};
