import { env } from "./env";
import { logger } from "../utils/logger";

export type SocketPerfBootstrapEnvSlice = {
  readonly nodeEnv: string;
  readonly socketIoPerMessageDeflate: boolean;
  readonly socketIoTransports: readonly string[];
  readonly payloadFrameGzipLevel: number | undefined;
  readonly socketAuthAccountSnapshotTtlMs: number;
  readonly socketConsumerAgentAccessSnapshotTtlMs: number;
  readonly socketIoRedisAdapterUrl?: string;
};

/**
 * Production boot hints for Socket transport CPU settings. Warns when
 * authority-authorizing socket snapshot TTLs are set above 0: those values
 * are ignored because invalidation is in-process.
 */
export const logSocketPerfBootstrapHints = (
  slice: SocketPerfBootstrapEnvSlice = {
    nodeEnv: env.nodeEnv,
    socketIoPerMessageDeflate: env.socketIoPerMessageDeflate,
    socketIoTransports: env.socketIoTransports,
    payloadFrameGzipLevel: env.payloadFrameGzipLevel,
    socketAuthAccountSnapshotTtlMs: env.socketAuthAccountSnapshotTtlMs,
    socketConsumerAgentAccessSnapshotTtlMs: env.socketConsumerAgentAccessSnapshotTtlMs,
    socketIoRedisAdapterUrl: env.socketIoRedisAdapterUrl,
  },
): void => {
  if (slice.socketIoRedisAdapterUrl?.trim()) {
    logger.info("socket_relay_sticky_sessions_required", {
      message:
        "Relay conversations, pending requests, streams and idempotency remain process-local. Sticky sessions (or equivalent affinity) are required when SOCKET_IO_REDIS_ADAPTER_URL is set.",
    });
  }

  if (
    slice.socketAuthAccountSnapshotTtlMs > 0 ||
    slice.socketConsumerAgentAccessSnapshotTtlMs > 0
  ) {
    logger.warn("socket_auth_snapshot_ttl_ignored_for_authority", {
      socketAuthAccountSnapshotTtlMs: slice.socketAuthAccountSnapshotTtlMs,
      socketConsumerAgentAccessSnapshotTtlMs: slice.socketConsumerAgentAccessSnapshotTtlMs,
      message:
        "SOCKET_AUTH_ACCOUNT_SNAPSHOT_TTL_MS and SOCKET_CONSUMER_AGENT_ACCESS_SNAPSHOT_TTL_MS do not skip account or agent-access revalidation. Keep both at 0.",
      remediation:
        "Block and role-loss bump authority_version without rotating credentials; invalidation is in-process. Keep both at 0 so another replica cannot keep a revoked grant.",
    });
  }

  if (slice.nodeEnv !== "production") {
    return;
  }

  if (slice.socketIoPerMessageDeflate) {
    logger.warn("socket_io_per_message_deflate_enabled_in_production", {
      remediation:
        "Set SOCKET_IO_PER_MESSAGE_DEFLATE=false (default). PayloadFrame already applies optional gzip; Engine.IO deflate doubles CPU.",
    });
  }

  if (slice.socketIoTransports.includes("polling")) {
    logger.warn("socket_io_polling_enabled_in_production", {
      transports: slice.socketIoTransports,
      remediation:
        "Prefer SOCKET_IO_TRANSPORTS=websocket (or unset in production for the websocket-only default) to avoid long-polling handshake/CPU overhead.",
    });
  }

  if (slice.payloadFrameGzipLevel !== undefined && slice.payloadFrameGzipLevel > 3) {
    logger.warn("payload_frame_gzip_level_high_in_production", {
      payloadFrameGzipLevel: slice.payloadFrameGzipLevel,
      remediation:
        "Set PAYLOAD_FRAME_GZIP_LEVEL=1..3 (production default when unset is 3) to reduce zlib CPU on high-throughput hubs.",
    });
  }
};
