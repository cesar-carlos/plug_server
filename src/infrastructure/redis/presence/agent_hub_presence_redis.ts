import { performance } from "node:perf_hooks";

import type {
  AgentHubPresencePort,
  AgentHubPresenceRecord,
} from "../../../domain/ports/agent_hub_presence.port";
import {
  noteAgentHubPresenceConnected,
  noteAgentHubPresenceDisconnected,
  noteAgentHubPresenceFallback,
  noteAgentHubPresenceSkippedEmptyUrl,
  observeAgentHubPresenceRedisLatency,
  noteAgentHubPresenceResolveRoutes,
  noteAgentHubPresenceResolveRoutesFallback,
} from "../../../application/services/agent_hub_presence_redis_metrics.service";
import { env } from "../../../shared/config/env";
import { logger } from "../../../shared/utils/logger";
import { validateRedisClusterTopology } from "../cluster/cluster_topology_validator";
import { createManagedRedisConnection } from "../connection/managed_redis_connection";
import {
  createPubSubInstrumentedRedisClients,
  type PubSubInstrumentedRedisClients,
} from "../connection/pubsub_instrumented_redis_client";
import { buildResilientRedisClientOptions } from "../connection/redis_client_options";
import type { InstrumentedRedisClient } from "../connection/instrumented_redis_client";
import {
  agentHubBridgeCmdChannel,
  agentHubBridgeReplyChannel,
  agentHubPresenceKey,
} from "./agent_hub_presence_keys";
import {
  parseAgentHubPresenceRecord,
  resolvePresenceRoutesWithMget,
} from "./agent_hub_presence_resolve_routes";

const dataConnection = createManagedRedisConnection();
let pubSubClients: PubSubInstrumentedRedisClients | undefined;
let pubSubUrlInUse: string | undefined;
let pubSubGeneration = 0;
let bridgeCommandHandler: ((message: string) => void) | undefined;

const toSafeErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const presenceTtlSeconds = (): number => Math.max(1, Math.ceil(env.agentHubPresenceTtlMs / 1000));

const recordCommandLatency = async <T>(fn: () => Promise<T>): Promise<T> => {
  const startedAt = performance.now();
  try {
    return await fn();
  } finally {
    observeAgentHubPresenceRedisLatency(performance.now() - startedAt);
  }
};

const getDataClient = (): InstrumentedRedisClient | undefined => dataConnection.getClient();

const parsePresenceRecord = parseAgentHubPresenceRecord;

const serializePresenceRecord = (record: AgentHubPresenceRecord): string => JSON.stringify(record);

const TOUCH_PRESENCE_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  return 0
end
local ok, record = pcall(cjson.decode, raw)
if not ok or type(record) ~= 'table' then
  return 0
end
record['lastSeenAtMs'] = tonumber(ARGV[1])
redis.call('SET', KEYS[1], cjson.encode(record), 'EX', tonumber(ARGV[2]))
return 1
`;

const REMOVE_IF_FIELD_MATCHES_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  return 0
end
local ok, record = pcall(cjson.decode, raw)
if not ok or type(record) ~= 'table' then
  return 0
end
if record[ARGV[1]] ~= ARGV[2] then
  return 0
end
redis.call('DEL', KEYS[1])
return 1
`;

class AgentHubPresenceRedis implements AgentHubPresencePort {
  readonly isEnabled: boolean;

  constructor(enabled: boolean) {
    this.isEnabled = enabled;
  }

  async upsert(
    agentId: string,
    input: Omit<AgentHubPresenceRecord, "lastSeenAtMs"> & { readonly lastSeenAtMs?: number },
  ): Promise<void> {
    if (!this.isEnabled) {
      return;
    }
    const client = getDataClient();
    if (client === undefined) {
      return;
    }
    const nowMs = Date.now();
    const record: AgentHubPresenceRecord = {
      hubInstanceId: input.hubInstanceId,
      socketId: input.socketId,
      connectedAtMs: input.connectedAtMs,
      lastSeenAtMs: input.lastSeenAtMs ?? nowMs,
    };
    await recordCommandLatency(() =>
      client.set(agentHubPresenceKey(agentId), serializePresenceRecord(record), {
        EX: presenceTtlSeconds(),
      }),
    );
  }

  async touch(agentId: string): Promise<void> {
    if (!this.isEnabled) {
      return;
    }
    const client = getDataClient();
    if (client === undefined) {
      return;
    }
    const key = agentHubPresenceKey(agentId);
    await recordCommandLatency(() =>
      client.eval(TOUCH_PRESENCE_SCRIPT, {
        keys: [key],
        arguments: [String(Date.now()), String(presenceTtlSeconds())],
      }),
    );
  }

  async removeIfHubInstanceMatches(agentId: string, hubInstanceId: string): Promise<void> {
    if (!this.isEnabled) {
      return;
    }
    const client = getDataClient();
    if (client === undefined) {
      return;
    }
    const key = agentHubPresenceKey(agentId);
    await recordCommandLatency(() =>
      client.eval(REMOVE_IF_FIELD_MATCHES_SCRIPT, {
        keys: [key],
        arguments: ["hubInstanceId", hubInstanceId],
      }),
    );
  }

  async removeIfSocketMatches(agentId: string, socketId: string): Promise<void> {
    if (!this.isEnabled) {
      return;
    }
    const client = getDataClient();
    if (client === undefined) {
      return;
    }
    const key = agentHubPresenceKey(agentId);
    await recordCommandLatency(() =>
      client.eval(REMOVE_IF_FIELD_MATCHES_SCRIPT, {
        keys: [key],
        arguments: ["socketId", socketId],
      }),
    );
  }

  async resolveRoute(
    agentId: string,
    mode?: "dispatch",
  ): Promise<{ readonly hubInstanceId: string } | null> {
    const client = this.isEnabled ? getDataClient() : undefined;
    if (client === undefined) {
      if (mode === "dispatch") throw new Error("Presence store unavailable");
      return null;
    }
    const raw = await recordCommandLatency(() => client.get(agentHubPresenceKey(agentId)));
    if (raw === null) {
      return null;
    }
    const record = parsePresenceRecord(raw);
    if (record === null) {
      if (mode === "dispatch") throw new Error("Invalid presence record");
      return null;
    }
    return { hubInstanceId: record.hubInstanceId };
  }

  async resolveRoutesStrict(
    agentIds: readonly string[],
  ): Promise<ReadonlyMap<string, { readonly hubInstanceId: string }>> {
    const client = getDataClient();
    if (!this.isEnabled || client === undefined || agentIds.length === 0) return new Map();
    return resolvePresenceRoutesWithMget([...new Set(agentIds)], (keys) =>
      recordCommandLatency(() => client.mGet([...keys])),
    );
  }

  async resolveRoutes(
    agentIds: readonly string[],
  ): Promise<ReadonlyMap<string, { readonly hubInstanceId: string }>> {
    const resolved = new Map<string, { readonly hubInstanceId: string }>();
    if (!this.isEnabled || agentIds.length === 0) {
      return resolved;
    }
    const client = getDataClient();
    if (client === undefined) {
      noteAgentHubPresenceResolveRoutesFallback();
      return resolved;
    }
    const uniqueIds = [...new Set(agentIds)];
    const startedAt = performance.now();
    try {
      const batched = await resolvePresenceRoutesWithMget(uniqueIds, (keys) =>
        recordCommandLatency(() => client.mGet([...keys])),
      );
      for (const [agentId, route] of batched) {
        resolved.set(agentId, route);
      }
      noteAgentHubPresenceResolveRoutes(uniqueIds.length, performance.now() - startedAt);
    } catch {
      noteAgentHubPresenceResolveRoutesFallback();
    }
    return resolved;
  }
}

let presencePort: AgentHubPresencePort = new AgentHubPresenceRedis(false);

export const getAgentHubPresencePort = (): AgentHubPresencePort => presencePort;

export const publishBridgeCommand = async (
  targetHubInstanceId: string,
  payload: string,
): Promise<boolean> => {
  const pub = pubSubClients?.pub;
  if (pub === undefined) {
    return false;
  }
  const channel = agentHubBridgeCmdChannel(targetHubInstanceId);
  const subscribers = await recordCommandLatency(() => pub.publish(channel, payload));
  return subscribers === 1;
};

export const publishBridgeReply = async (
  correlationId: string,
  payload: string,
): Promise<boolean> => {
  const pub = pubSubClients?.pub;
  if (pub === undefined) {
    return false;
  }
  const channel = agentHubBridgeReplyChannel(correlationId);
  const subscribers = await recordCommandLatency(() => pub.publish(channel, payload));
  return subscribers === 1;
};

export const waitForBridgeReply = (
  correlationId: string,
  timeoutMs: number,
  publish: () => Promise<boolean>,
  signal?: AbortSignal,
): Promise<string> => {
  const sub = pubSubClients?.sub;
  if (sub === undefined) {
    return Promise.reject(new Error("Bridge forward Redis subscriber unavailable"));
  }

  const replyChannel = agentHubBridgeReplyChannel(correlationId);

  return new Promise<string>((resolve, reject) => {
    let settled = false;

    const finish = (fn: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      void sub.unsubscribe(replyChannel, listener).catch(() => undefined);
      fn();
    };

    const listener = (message: string): void => {
      finish(() => resolve(message));
    };
    const abort = (): void => finish(() => reject(new Error("Bridge forward aborted")));

    const timer = setTimeout(() => {
      finish(() => reject(new Error("Bridge forward reply timed out")));
    }, timeoutMs);
    timer.unref?.();

    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, { once: true });
    // SUBSCRIBE and PUBLISH use different TCP connections. Await the server's
    // acknowledgement so even an immediate owner response cannot be lost.
    void sub
      .subscribe(replyChannel, listener)
      .then(async () => {
        if (settled) return;
        if (pubSubClients?.sub !== sub || !(await publish())) {
          finish(() => reject(new Error("Bridge forward publish unavailable")));
        }
      })
      .catch((error: unknown) => {
        finish(() => reject(error instanceof Error ? error : new Error("Bridge forward failed")));
      });
  });
};

// A stable listener avoids duplicate dispatch on repeated initialization.
const receiveBridgeCommand = (message: string): void => bridgeCommandHandler?.(message);
const subscribeBridgeCommandChannel = async (): Promise<void> => {
  const hubInstanceId = env.hubInstanceId.trim();
  const sub = pubSubClients?.sub;
  if (sub === undefined || hubInstanceId === "") {
    if (hubInstanceId === "") {
      logger.warn("agent_hub_bridge_subscribe_skipped_empty_hub_instance_id");
    }
    return;
  }
  const channel = agentHubBridgeCmdChannel(hubInstanceId);
  try {
    await sub.subscribe(channel, receiveBridgeCommand);
  } catch {
    if (pubSubClients?.sub !== sub) return;
    logger.error("agent_hub_bridge_subscribe_failed");
    noteAgentHubPresenceFallback();
    await closeAgentHubPresenceRedis();
  }
};

export const startBridgeCommandSubscriber = (handler: (message: string) => void): void => {
  bridgeCommandHandler = handler;
  if (pubSubClients) {
    void subscribeBridgeCommandChannel().catch(() =>
      logger.error("agent_hub_bridge_subscribe_failed"),
    );
  }
};

export async function initAgentHubPresenceRedis(): Promise<void> {
  const url = env.agentHubPresenceRedisUrl.trim();
  if (!env.agentHubPresenceEnabled || url === "") {
    await closeAgentHubPresenceRedis();
    presencePort = new AgentHubPresenceRedis(false);
    noteAgentHubPresenceSkippedEmptyUrl();
    logger.info("agent_hub_presence_redis_skipped", {
      reason: env.agentHubPresenceEnabled ? "AGENT_HUB_PRESENCE_REDIS_URL empty" : "disabled",
    });
    return;
  }

  if (dataConnection.isConnectedTo(url) && pubSubClients !== undefined && pubSubUrlInUse === url) {
    presencePort = new AgentHubPresenceRedis(true);
    await subscribeBridgeCommandChannel();
    return;
  }

  await closeAgentHubPresenceRedis();

  const dataResult = await dataConnection.connect({
    url,
    logName: "agent_hub_presence_redis",
    buildCallbacks: (isCurrent) => ({
      onConnected: () => {
        if (!isCurrent()) {
          return;
        }
        noteAgentHubPresenceConnected();
        logger.info("agent_hub_presence_redis_connected");
      },
      onError: () => {
        if (!isCurrent()) {
          return;
        }
        noteAgentHubPresenceFallback();
      },
      onEnd: () => {
        if (!isCurrent()) {
          return;
        }
        noteAgentHubPresenceDisconnected();
      },
      onReadyAfterReconnect: () => {
        if (!isCurrent()) {
          return;
        }
        noteAgentHubPresenceConnected();
      },
      onFallback: (error: unknown) => {
        noteAgentHubPresenceFallback();
        logger.warn("agent_hub_presence_redis_fallback_memory", {
          message: toSafeErrorMessage(error),
        });
        presencePort = new AgentHubPresenceRedis(false);
      },
    }),
  });

  if (dataResult === undefined) {
    presencePort = new AgentHubPresenceRedis(false);
    return;
  }

  const generation = ++pubSubGeneration;
  const isPubSubCurrent = (): boolean => generation === pubSubGeneration;

  const pubSub = await createPubSubInstrumentedRedisClients({
    url,
    logName: "agent_hub_bridge_pubsub",
    buildClientOptions: () => ({
      ...buildResilientRedisClientOptions({ url, logName: "agent_hub_bridge_pubsub" }),
      disableOfflineQueue: true,
    }),
    isCurrent: isPubSubCurrent,
    callbacks: {
      onConnected: () => {
        if (!isPubSubCurrent()) {
          return;
        }
        logger.info("agent_hub_bridge_pubsub_connected");
      },
      onError: () => {
        if (!isPubSubCurrent()) {
          return;
        }
        noteAgentHubPresenceFallback();
      },
      onEnd: () => {
        if (!isPubSubCurrent()) {
          return;
        }
      },
      onFallback: (error: unknown) => {
        logger.warn("agent_hub_bridge_pubsub_fallback", {
          message: toSafeErrorMessage(error),
        });
      },
    },
  });

  if (pubSub === undefined) {
    await dataConnection.teardown();
    presencePort = new AgentHubPresenceRedis(false);
    return;
  }

  pubSubClients = pubSub;
  pubSubUrlInUse = url;
  presencePort = new AgentHubPresenceRedis(true);

  await validateRedisClusterTopology({
    client: dataResult.client,
    logName: "agent_hub_presence_redis",
    sampleKeys: [agentHubPresenceKey("probe"), agentHubBridgeCmdChannel("probe")],
  });

  await subscribeBridgeCommandChannel();
}

export async function closeAgentHubPresenceRedis(): Promise<void> {
  pubSubGeneration += 1;
  if (pubSubClients !== undefined) {
    await pubSubClients.close();
    pubSubClients = undefined;
  }
  pubSubUrlInUse = undefined;
  await dataConnection.teardown();
  presencePort = new AgentHubPresenceRedis(false);
  noteAgentHubPresenceDisconnected();
}

export const isAgentHubPresenceRedisActive = (): boolean =>
  env.agentHubPresenceEnabled && getDataClient() !== undefined && pubSubClients !== undefined;
