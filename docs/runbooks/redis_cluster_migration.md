# Redis Cluster readiness and migration constraints

**Status — preflight only.** The hub constructs [command clients](../../src/infrastructure/redis/connection/instrumented_redis_client.ts)
and [Pub/Sub clients](../../src/infrastructure/redis/connection/pubsub_instrumented_redis_client.ts)
with `createClient`. The [topology validator](../../src/infrastructure/redis/cluster/cluster_topology_validator.ts)
checks key placement. It does not implement routing across nodes or establish
that the deployment handles `MOVED` and `ASK` redirects.

## Run an isolated preflight

Use a disposable target with permission to create and delete test keys and
load a Lua script. Supply `REDIS_CLUSTER_URLS` through the test environment.
The [readiness script](../../scripts/redis-cluster-readiness-check.ts) accepts
a comma-separated list but connects to the **first URL only**. This variable
configures the probe. Runtime endpoints are listed in the [module map](../../src/infrastructure/redis/README.md#module-purposes).

```sh
npx tsx scripts/redis-cluster-readiness-check.ts
```

The script checks cluster information and sample key slots, then exercises
counters, expiry, Lua and stream commands. Record the endpoint identifier,
tenant, results and errors without exposing credentials. A zero exit code
covers the sampled operations on that connection only.

## Before considering a cutover

- Verify routing, failover and reconnect behavior with the actual hub clients
  and target topology. Include Pub/Sub, presence, scripts and transactions.
- Check [key placement](../adrs/0002-hash-tag-prefix.md) and [tenant namespaces](../adrs/0006-redis-multi-tenancy.md).
  Changing `REDIS_TENANT_ID` changes the keys visible to the application.
- Keep idempotency reads and writes on consistent data. An empty destination
  used as a read replica can hide existing records.
- Plan how to preserve active windows, idempotency entries, locks,
  [stream backlog and cursors](../infrastructure/redis_streams_agent_backlog.md).
  Test recovery with records created before and during the transition.
- Compare `/api/v1/health/redis`, [dashboard metrics](../grafana/redis_dashboard.json)
  and end-to-end behavior before and after the isolated exercise.

## Recovery

Keep the original store available. If a rehearsal fails, pause writes and
compare both stores before restoring the original endpoints. Switching URLs
does not transfer new records back. Reconcile deliveries and idempotency
state before resuming traffic. Preserve the evidence for each affected module.
