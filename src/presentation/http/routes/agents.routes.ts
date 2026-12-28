import { Router } from "express";
import { recoverAgentInstallation } from "../controllers/agent_installation.controller";
import { recoveryBodySchema } from "../validators/auth.validator";
import { loginRateLimit } from "../middlewares/rate_limit.middleware";

import {
  listConnectedAgents,
  patchMyAgentProfile,
  proxyCommandToAgent,
  auditCommandRejection,
} from "../controllers/agents.controller";
import { asyncHandler } from "../middlewares/async_handler";
import {
  requireAuthAndActiveAccount,
  requireAuthAndActiveAccountSnapshot,
  requirePrincipalAuthAndFreshActiveAccount,
} from "../middlewares/auth.middleware";
import {
  agentsCommandsIpRateLimit,
  agentsSelfProfileRateLimit,
  agentsCommandsUserRateLimit,
} from "../middlewares/rate_limit.middleware";
import { validateRequest } from "../middlewares/validate.middleware";
import {
  agentCommandBodySchema,
  listConnectedAgentsQuerySchema,
} from "../validators/agents.validator";
import {
  agentSelfProfileHttpBodySchema,
  agentSelfProfileParamsSchema,
} from "../validators/agent_self_profile.validator";

export const agentsRouter = Router();
/**
 * @openapi
 * /agents/{agentId}/recover-installation:
 *   post:
 *     summary: Rotate an offline installation with owner reauthentication
 *     tags: [Agents]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - {in: path, name: agentId, required: true, schema: {type: string, format: uuid}}
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [password, installationId, installationSecret, expectedInstallationVersion]
 *             properties:
 *               password: {type: string, writeOnly: true}
 *               installationId: {type: string, format: uuid}
 *               installationSecret: {type: string, pattern: '^[a-f0-9]{64}$', writeOnly: true}
 *               provisional:
 *                 type: object
 *                 description: Optional proof for best-effort cleanup of an unused provisional agent after registration.
 *                 required: [agentId, secret]
 *                 properties:
 *                   agentId: {type: string, format: uuid}
 *                   secret: {type: string, pattern: '^[a-f0-9]{64}$', writeOnly: true}
 *               expectedInstallationVersion: {type: integer, minimum: 0}
 *     responses:
 *       200:
 *         description: Original agentId, installationId and next installationVersion
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [agentId, installationId, installationVersion]
 *               properties:
 *                 agentId: {type: string, format: uuid}
 *                 installationId: {type: string, format: uuid}
 *                 installationVersion: {type: integer, minimum: 1}
 *       403: {description: Active ownership and password required}
 *       409: {description: SESSION_ACTIVE or INSTALLATION_CHANGED}
 */
agentsRouter.post(
  "/:agentId/recover-installation",
  ...requireAuthAndActiveAccount,
  loginRateLimit,
  validateRequest({ params: agentSelfProfileParamsSchema, body: recoveryBodySchema }),
  asyncHandler(recoverAgentInstallation),
);

/**
 * @openapi
 * /agents:
 *   get:
 *     summary: List registered plug_agents (online)
 *     description: >
 *       Returns agents that have successfully emitted agent:register in the /agents Socket.IO namespace.
 *       Personal scope (default for non-admin, optional for Admin) lists only agents linked to the
 *       authenticated owner. Global scope is Admin only and lists every connected agent on this process.
 *       Connection observed here is not catalog status and is not cluster-wide.
 *       Optional `page` and `pageSize` query parameters slice the filtered in-memory result after visibility rules;
 *       when omitted, the full visible set is returned. Practical scale is bounded by connected agents on this instance.
 *       Requires Bearer token. In non-production, global Admin receives _diagnostic.socketConnectionsInAgentsNamespace
 *       (raw socket count) for debugging; personal listings do not receive this field.
 *     tags: [Agents]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           minimum: 1
 *       - in: query
 *         name: pageSize
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *       - in: query
 *         name: scope
 *         schema:
 *           type: string
 *           enum: [personal, global]
 *     responses:
 *       200:
 *         description: List of registered agents
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [agents, count]
 *               description: Supplying page or pageSize returns all three pagination fields. Unpaged requests omit all three.
 *               oneOf:
 *                 - required: [page, pageSize, total]
 *                 - not:
 *                     anyOf:
 *                       - required: [page]
 *                       - required: [pageSize]
 *                       - required: [total]
 *               properties:
 *                 page: {type: integer, minimum: 1}
 *                 pageSize: {type: integer, minimum: 1, maximum: 100}
 *                 total: {type: integer, minimum: 0}
 *                 agents:
 *                   type: array
 *                   items:
 *                     type: object
 *                     required: [agentId]
 *                     properties:
 *                       agentId:
 *                         type: string
 *                       socketId:
 *                         type: string
 *                       userId:
 *                         type: string
 *                         nullable: true
 *                       capabilities:
 *                         type: object
 *                       connectedAt:
 *                         type: string
 *                         format: date-time
 *                       lastSeenAt:
 *                         type: string
 *                         format: date-time
 *                 count:
 *                   type: integer
 *                 _diagnostic:
 *                   type: object
 *                   description: Present only for admin role and non-production
 *                   properties:
 *                     socketConnectionsInAgentsNamespace:
 *                       type: integer
 *                       description: Raw socket count in /agents namespace (for debugging)
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
agentsRouter.get(
  "/",
  ...requireAuthAndActiveAccountSnapshot,
  validateRequest({ query: listConnectedAgentsQuerySchema }),
  asyncHandler(listConnectedAgents),
);

/**
 * @openapi
 * /agents/{agentId}/profile:
 *   patch:
 *     summary: Update the authenticated agent profile
 *     description: >
 *       Self-service profile update for agents authenticated with a token issued by `POST /auth/agent-login`.
 *       The path `agentId` must match the JWT `agent_id` claim. The route works even when the agent is not
 *       connected to the `/agents` Socket.IO namespace and persists the updated catalog snapshot immediately.
 *       Omitted fields keep their stored values. `null` clears optional fields. Empty strings are normalized
 *       to `null` for nullable text fields and rejected for `name`.
 *       Send `expectedProfileVersion` (or rely on body `idempotencyKey` / `Idempotency-Key` header) for safe retries
 *       and optimistic concurrency; the response `agent.profileVersion` is the new server revision after a successful write.
 *     tags: [Agents]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: agentId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: header
 *         name: Idempotency-Key
 *         required: false
 *         description: >
 *           Preferred idempotency token for safe retries. When present, it must be reused with the same JSON body;
 *           reusing it with a different profile payload returns 409. Equivalent to body field `idempotencyKey` with prefix applied server-side.
 *         schema:
 *           type: string
 *           minLength: 1
 *           maxLength: 256
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/AgentSelfProfilePatchRequest'
 *     responses:
 *       200:
 *         description: Updated agent snapshot
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [agent]
 *               properties:
 *                 agent:
 *                   $ref: '#/components/schemas/AgentCatalogRecord'
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       409:
 *         description: >
 *           Optimistic concurrency or idempotency conflict: `expectedProfileVersion` does not match the current
 *           server `profileVersion`, or the same idempotency key was reused with a different profile payload.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       429:
 *         description: Too many profile updates in a short period
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
agentsRouter.patch(
  "/:agentId/profile",
  ...requireAuthAndActiveAccount,
  agentsSelfProfileRateLimit,
  validateRequest({
    params: agentSelfProfileParamsSchema,
    body: agentSelfProfileHttpBodySchema,
  }),
  asyncHandler(patchMyAgentProfile),
);

/**
 * @openapi
 * /agents/commands:
 *   post:
 *     summary: Proxy JSON-RPC command(s) to a connected agent
 *     description: >
 *       Explicit string ids and api_version must contain a non-whitespace character.
 *       After dispatch a 503 SERVICE_UNAVAILABLE can include error.details.commandDispatched and
 *       error.details.outcomeUnknown set to true. Reconcile before any new execution. Older hubs
 *       may omit these fields even after dispatch.
 *       Authenticated HTTP bridge mode. The client sends `agentId` plus either a single JSON-RPC command
 *       object or a JSON-RPC batch array (max 32 items). The API forwards the payload to the connected
 *       agent over Socket.IO (/agents), waits for response when at least one command has non-null `id`,
 *       and returns a normalized response.
 *       Columnar agent stream chunks are reconstructed into the existing row-map representation before
 *       REST materialization. Nonempty rows take precedence, without duplication; public envelopes,
 *       terminal status and row/byte limits remain unchanged.
 *       The authenticated user (`sub` in the JWT) must be linked to `agentId` via the user→agent list (admin-managed);
 *       otherwise the call fails with `403`. The agent must exist in the catalog and be `active`.
 *       If `id` is omitted, the server assigns a UUID before forwarding so the agent can correlate
 *       `rpc:response` (HTTP `200`). Explicit `id: null` is a JSON-RPC notification: no response is
 *       awaited and the route returns `202 Accepted` when every item is a notification.
 *       Top-level `pagination` is supported only for single `sql.execute` and is injected into
 *       `command.params.options` before dispatch.
 *       Socket payload hardening is enabled in the bridge layer:
 *       compressed payload max 10MB, decoded payload max 10MB, max inflation ratio 10x,
 *       and optional HMAC signature verification when the frame includes `signature`.
 *       Optional `payloadFrameCompression` on the body selects gzip policy for PayloadFrames the hub
 *       emits on `rpc:request` toward the agent (`default` = auto above 4096 B, `none`, `always`).
 *       Rate limits: per JWT `sub` (`REST_AGENTS_COMMANDS_RATE_LIMIT_MAX` / `_WINDOW_MS`); optional per-IP cap
 *       when `REST_AGENTS_COMMANDS_RATE_LIMIT_IP_MAX` > 0 (use `trust proxy` behind reverse proxies).
 *       See `components.schemas.SocketBridgeSecurityNotes` for the documented hardening profile.
 *     tags: [Agents]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/AgentCommandRequest'
 *           examples:
 *             sqlExecuteWithMeta:
 *               summary: Single sql.execute with api_version/meta
 *               value:
 *                 agentId: "3183a9f2-429b-46d6-a339-3580e5e5cb31"
 *                 timeoutMs: 15000
 *                 command:
 *                   jsonrpc: "2.0"
 *                   method: "sql.execute"
 *                   id: "req-123"
 *                   api_version: "2.5"
 *                   meta:
 *                     traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00"
 *                     tracestate: "vendor=value"
 *                   params:
 *                     sql: "SELECT 1"
 *                     client_token: "token-value"
 *             sqlExecuteWithPagination:
 *               summary: sql.execute with top-level body.pagination (injected into params.options)
 *               value:
 *                 agentId: "3183a9f2-429b-46d6-a339-3580e5e5cb31"
 *                 pagination:
 *                   page: 1
 *                   pageSize: 100
 *                 command:
 *                   jsonrpc: "2.0"
 *                   method: "sql.execute"
 *                   id: "page-1"
 *                   params:
 *                     sql: "SELECT id, name FROM users ORDER BY id"
 *                     client_token: "token-value"
 *             sqlExecutePreserve:
 *               summary: sql.execute with execution_mode preserve (no managed pagination rewrite)
 *               value:
 *                 agentId: "3183a9f2-429b-46d6-a339-3580e5e5cb31"
 *                 command:
 *                   jsonrpc: "2.0"
 *                   method: "sql.execute"
 *                   id: "req-preserve-001"
 *                   params:
 *                     sql: "SELECT * FROM users LIMIT 10"
 *                     client_token: "token-value"
 *                     options:
 *                       execution_mode: "preserve"
 *             sqlCancel:
 *               summary: sql.cancel by execution_id or request_id, with the same client token that started the SQL
 *               value:
 *                 agentId: "3183a9f2-429b-46d6-a339-3580e5e5cb31"
 *                 command:
 *                   jsonrpc: "2.0"
 *                   method: "sql.cancel"
 *                   id: "req-cancel-1"
 *                   params:
 *                     execution_id: "exec-456"
 *                     request_id: "stream-req-1"
 *                     client_token: "token-value"
 *             rpcDiscover:
 *               summary: rpc.discover (OpenRPC catalog from agent)
 *               value:
 *                 agentId: "3183a9f2-429b-46d6-a339-3580e5e5cb31"
 *                 command:
 *                   jsonrpc: "2.0"
 *                   method: "rpc.discover"
 *                   id: "discover-1"
 *                   params: {}
 *             sqlExecuteMultiResult:
 *               summary: Single sql.execute with multi_result enabled
 *               value:
 *                 agentId: "3183a9f2-429b-46d6-a339-3580e5e5cb31"
 *                 command:
 *                   jsonrpc: "2.0"
 *                   method: "sql.execute"
 *                   id: "multi-result-1"
 *                   params:
 *                     sql: "SELECT * FROM users; SELECT COUNT(*) AS orders_count FROM orders"
 *                     client_token: "token-value"
 *                     options:
 *                       multi_result: true
 *             sqlExecuteUpdate:
 *               summary: Single sql.execute with UPDATE
 *               value:
 *                 agentId: "3183a9f2-429b-46d6-a339-3580e5e5cb31"
 *                 command:
 *                   jsonrpc: "2.0"
 *                   method: "sql.execute"
 *                   id: "update-1"
 *                   params:
 *                     sql: "UPDATE users SET status = :status, updated_at = CURRENT_TIMESTAMP WHERE id = :id"
 *                     params:
 *                       id: 42
 *                       status: "inactive"
 *                     client_token: "token-value"
 *             sqlExecuteDelete:
 *               summary: Single sql.execute with DELETE
 *               value:
 *                 agentId: "3183a9f2-429b-46d6-a339-3580e5e5cb31"
 *                 command:
 *                   jsonrpc: "2.0"
 *                   method: "sql.execute"
 *                   id: "delete-1"
 *                   params:
 *                     sql: "DELETE FROM sessions WHERE expires_at < :cutoff"
 *                     params:
 *                       cutoff: "2026-03-01T00:00:00Z"
 *                     client_token: "token-value"
 *             sqlExecuteBatchDml:
 *               summary: sql.executeBatch with SELECT, INSERT, UPDATE and DELETE
 *               value:
 *                 agentId: "3183a9f2-429b-46d6-a339-3580e5e5cb31"
 *                 command:
 *                   jsonrpc: "2.0"
 *                   method: "sql.executeBatch"
 *                   id: "batch-dml-1"
 *                   params:
 *                     commands:
 *                       - sql: "SELECT id, status FROM users WHERE id = :id"
 *                         params:
 *                           id: 42
 *                         execution_order: 0
 *                       - sql: "INSERT INTO audit_logs (entity, entity_id, action) VALUES ('user', :id, 'status_change')"
 *                         params:
 *                           id: 42
 *                         execution_order: 1
 *                       - sql: "UPDATE users SET status = :status WHERE id = :id"
 *                         params:
 *                           id: 42
 *                           status: "inactive"
 *                         execution_order: 2
 *                       - sql: "DELETE FROM user_sessions WHERE user_id = :id"
 *                         params:
 *                           id: 42
 *                         execution_order: 3
 *                     client_token: "token-value"
 *                     options:
 *                       transaction: true
 *                       timeout_ms: 30000
 *             sqlExecutePayloadFrameCompression:
 *               summary: sql.execute with hub→agent PayloadFrame gzip policy (always)
 *               value:
 *                 agentId: "3183a9f2-429b-46d6-a339-3580e5e5cb31"
 *                 payloadFrameCompression: "always"
 *                 command:
 *                   jsonrpc: "2.0"
 *                   method: "sql.execute"
 *                   id: "req-compress-1"
 *                   params:
 *                     sql: "SELECT 1"
 *                     client_token: "token-value"
 *             batchMixedNotification:
 *               summary: JSON-RPC batch with notification item
 *               value:
 *                 agentId: "3183a9f2-429b-46d6-a339-3580e5e5cb31"
 *                 command:
 *                   - jsonrpc: "2.0"
 *                     method: "sql.execute"
 *                     id: "batch-q1"
 *                     params:
 *                       sql: "SELECT 1"
 *                   - jsonrpc: "2.0"
 *                     method: "sql.execute"
 *                     id: null
 *                     params:
 *                       sql: "INSERT INTO logs (msg) VALUES ('ok')"
 *                   - jsonrpc: "2.0"
 *                     method: "sql.execute"
 *                     id: "batch-q2"
 *                     params:
 *                       sql: "SELECT 2"
 *     responses:
 *       200:
 *         description: >
 *           Command proxied and normalized JSON-RPC response returned (success or agent-side error).
 *           When the agent exists in the catalog but has no live `/agents` socket, correlatable
 *           requests return HTTP 200 with a normalized JSON-RPC error (`code: -32000`, `message: agent_offline`)
 *           instead of HTTP 503; pure-notification batches remain 503 in that offline case.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AgentCommandResponse200'
 *       202:
 *         description: Notification accepted (no JSON-RPC response expected)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AgentCommandResponse202'
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         description: Agent not found or not in catalog
 *       503:
 *         $ref: '#/components/responses/ServiceUnavailable'
 */
agentsRouter.post(
  "/commands",
  ...requirePrincipalAuthAndFreshActiveAccount,
  auditCommandRejection,
  agentsCommandsIpRateLimit,
  agentsCommandsUserRateLimit,
  validateRequest({ body: agentCommandBodySchema }),
  asyncHandler(proxyCommandToAgent),
);
