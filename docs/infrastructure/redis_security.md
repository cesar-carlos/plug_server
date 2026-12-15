# Redis security checklist

Use the [module map](../../src/infrastructure/redis/README.md#module-purposes)
to inventory the endpoints used by the adapter, presence, rate limits,
idempotency, optional read replica and event streams. Presence falls back
to the adapter URL when its own URL is empty.

## 1. Always authenticate in production

Use one of:

- `rediss://default:<password>@host:6380` (TLS + auth — preferred)
- `redis://default:<password>@host:6379` (auth without TLS — only on a private
  network you fully control)

Plain `redis://host:6379` is acceptable in development only.

With `NODE_ENV=production` and `STRICT_REDIS_AUTH=true`, the
[environment validator](../../src/shared/config/env.ts) rejects plain
`redis://` URLs without a password for the adapter, both rate limit stores,
the primary idempotency store and effective presence endpoint. Check the
stream and optional read endpoints separately. Successful configuration
parsing alone does not establish connectivity or authentication.

## 2. Prefer TLS

`rediss://` is the recommended scheme for any deployment that crosses VPC,
availability-zone, or cloud-provider boundaries. `node-redis` will negotiate
TLS automatically when the URL scheme is `rediss://`.

Managed Redis services (AWS ElastiCache, GCP Memorystore, Redis Cloud, Upstash,
Railway, etc.) typically expose `rediss://` endpoints out of the box.

## 3. Restrict network access

If running self-hosted Redis without TLS:

- Bind to `127.0.0.1` (single-node deploys) or to the private subnet only.
- Use a security group / firewall rule so only the hub replicas can reach it.
- Never expose 6379 to the public internet, even with a password.

## 4. Use ACLs for least privilege

Review commands, key patterns and Pub/Sub channels for each enabled
[module](../../src/infrastructure/redis/README.md#module-purposes).
Include Lua scripts, transactions, stream consumers and the configured
adapter prefix where applicable. Test these permissions in isolation with
the same tenant configuration. A key prefix alone does not enforce access.

## 5. Memory and eviction

Evicting a key early can reset a rate counter or remove an idempotency
record before its TTL. Separate logical databases on one instance share
memory pressure. Use independent instances when workloads require different
eviction policies or capacity isolation.

For [event streams](redis_streams_agent_backlog.md), check retention, trimming
and failed appends. With `noeviction`, writes may fail at the memory limit.
Monitor these failures alongside backlog size and consumer progress.

## 6. Observability

Check `GET /api/v1/health/redis` alongside the [Redis dashboard](../grafana/redis_dashboard.json)
and [metrics guide](../observability/observability.md). Distinguish a disabled
module from a disconnected client, open circuit or local fallback.

## 7. Resilience defaults

[buildResilientRedisClientOptions](../../src/infrastructure/redis/connection/redis_client_options.ts)
sets `socket.connectTimeout` and a capped exponential `reconnectStrategy` on
every client. Override per-deployment via:

- `REDIS_DEFAULT_CONNECT_TIMEOUT_MS` (default 5000)
- `REDIS_DEFAULT_RECONNECT_BASE_MS` (default 200)
- `REDIS_DEFAULT_RECONNECT_MAX_MS` (default 5000)

The Socket.IO adapter keeps its own backoff envs for backwards compatibility:
`SOCKET_IO_REDIS_ADAPTER_RECONNECT_BASE_MS` / `_RECONNECT_MAX_MS`.
