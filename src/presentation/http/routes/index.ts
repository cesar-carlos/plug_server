import { env } from "../../../shared/config/env";
import { createManagementRouter } from "./management.routes";
import { pwaRouter } from "./pwa.routes";
import { clientDelegationRouter } from "./client_delegation.routes";
import { Router } from "express";

import { getHealth, getHealthLive, getHealthReady } from "../controllers/health.controller";
import { getRedisHealth } from "../controllers/health_redis.controller";
import { attachHttpRequestId } from "../helpers/http_success_response";
import { getMetrics } from "../controllers/metrics.controller";
import { asyncHandler } from "../middlewares/async_handler";
import { requireAuthAndActiveAccount, requireRole } from "../middlewares/auth.middleware";
import { validateRequest } from "../middlewares/validate.middleware";
import { healthQuerySchema } from "../validators/health.validator";
import { agentsRouter } from "./agents.routes";
import { authRouter } from "./auth.routes";
import { agentCatalogRouter } from "./agent_catalog.routes";
import { adminActivityRouter } from "./admin_activity.routes";
import { adminDirectoryRouter } from "./admin_directory.routes";
import { datasetAdminRouter, datasetsRouter } from "./datasets.routes";
import { adminUsersRouter } from "./admin_users.routes";
import { userAgentsRouter } from "./user_agents.routes";
import { clientAuthRouter } from "./client_auth.routes";
import { clientAgentsRouter, clientAccessReviewRouter } from "./client_agents.routes";
import { clientSocketEventsRouter } from "./client_socket_events.routes";
import { userClientsRouter } from "./user_clients.routes";

export const httpRouter = Router();
if (env.managementOrigins.size > 0) httpRouter.use(createManagementRouter());

httpRouter.use("/admin/activity", adminActivityRouter);
httpRouter.use("/admin/datasets", datasetAdminRouter);
httpRouter.use("/datasets", datasetsRouter);
httpRouter.use("/admin", adminDirectoryRouter);
httpRouter.use("/client/me/pwa", pwaRouter);

httpRouter.use("/auth", authRouter);
httpRouter.use("/client-auth/persona-delegations", clientDelegationRouter);
httpRouter.use("/client-auth", clientAuthRouter);
// Resolve these prefixes before entering the unrelated catch-all client routers.
httpRouter.use("/agents/catalog", agentCatalogRouter);
httpRouter.use("/agents", agentsRouter);
httpRouter.use("/", clientAgentsRouter);
httpRouter.use("/", clientSocketEventsRouter);
httpRouter.use("/client-access", clientAccessReviewRouter);
httpRouter.use("/admin/users", adminUsersRouter);
httpRouter.use("/", userAgentsRouter);
httpRouter.use("/", userClientsRouter);

/**
 * @openapi
 * /ping:
 *   get:
 *     summary: Ping
 *     description: Lightweight liveness check. Returns pong if the server is up.
 *     tags:
 *       - Health
 *     responses:
 *       200:
 *         description: Server is alive
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: pong
 *                 requestId:
 *                   type: string
 *                   example: 0d2a9475-ccf8-4f03-a64c-ef75f9b2f5c6
 */
httpRouter.get("/ping", (_request, response) => {
  response
    .status(200)
    .json(
      attachHttpRequestId({ message: "pong" }, response.locals.requestId as string | undefined),
    );
});

/**
 * @openapi
 * /metrics:
 *   get:
 *     summary: Prometheus metrics
 *     description: Returns application metrics in Prometheus text format.
 *     tags:
 *       - Health
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Metrics payload
 *         content:
 *           text/plain:
 *             schema:
 *               type: string
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
httpRouter.get("/metrics", ...requireAuthAndActiveAccount, requireRole("admin"), getMetrics);

/**
 * @openapi
 * /health/live:
 *   get:
 *     summary: Liveness check endpoint
 *     tags:
 *       - Health
 *     responses:
 *       200:
 *         description: Process is alive
 */
httpRouter.get("/health/live", getHealthLive);

/**
 * @openapi
 * /health/redis:
 *   get:
 *     summary: Per-module Redis health check
 *     description: |
 *       Reports the connection state of every Redis-backed module (Socket.IO adapter,
 *       socket rate-limit, REST rate-limit, distributed idempotency, agent event stream).
 *       Returns 200 when every module is either `active` or `skipped` (URL not configured),
 *       and 503 when any module is `disconnected` or `circuit_open`. Suitable for K8s
 *       readiness probes that need Redis liveness independently from Postgres.
 *
 *       Module reasons:
 *
 *       - `skipped`: the module's `*_REDIS_URL` is empty (opt-in module not enabled);
 *       - `disconnected`: URL configured but the client lost the TCP connection;
 *       - `circuit_open`: short circuit breaker open after repeated command failures.
 *     tags:
 *       - Health
 *     responses:
 *       200:
 *         description: All Redis modules healthy or skipped
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required:
 *                 - status
 *                 - modules
 *               properties:
 *                 status:
 *                   type: string
 *                   enum: [ok, degraded]
 *                   example: ok
 *                 modules:
 *                   type: object
 *                   required:
 *                     - adapter
 *                     - socketRateLimit
 *                     - restRateLimit
 *                     - idempotency
 *                     - agentEventStream
 *                   properties:
 *                     adapter:
 *                       $ref: '#/components/schemas/RedisModuleHealth'
 *                     socketRateLimit:
 *                       $ref: '#/components/schemas/RedisModuleHealth'
 *                     restRateLimit:
 *                       $ref: '#/components/schemas/RedisModuleHealth'
 *                     idempotency:
 *                       $ref: '#/components/schemas/RedisModuleHealth'
 *                     agentEventStream:
 *                       $ref: '#/components/schemas/RedisModuleHealth'
 *       503:
 *         description: At least one Redis module is degraded
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required:
 *                 - status
 *                 - modules
 *               properties:
 *                 status:
 *                   type: string
 *                   enum: [degraded]
 *                   example: degraded
 *                 modules:
 *                   type: object
 *                   additionalProperties:
 *                     $ref: '#/components/schemas/RedisModuleHealth'
 */
httpRouter.get("/health/redis", getRedisHealth);

/**
 * @openapi
 * /health/ready:
 *   get:
 *     summary: Readiness check endpoint
 *     tags:
 *       - Health
 *     responses:
 *       200:
 *         description: Application is ready to receive traffic
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: ok
 *                 mode:
 *                   type: string
 *                   example: ready
 *                 checks:
 *                   type: object
 *                   properties:
 *                     envLoaded:
 *                       type: boolean
 *                     swaggerEnabled:
 *                       type: boolean
 *                       description: Mirrors SWAGGER_ENABLED; if true but /docs returns 503 publicly, fix Nginx/CDN not the app
 *                     database:
 *                       type: boolean
 *       503:
 *         description: Not ready (e.g. database probe failed)
 */
httpRouter.get("/health/ready", asyncHandler(getHealthReady));

/**
 * @openapi
 * /health:
 *   get:
 *     summary: Health check endpoint
 *     description: Returns the current health status of the application, uptime, environment, and request ID.
 *     tags:
 *       - Health
 *     responses:
 *       200:
 *         description: Application is healthy
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: ok
 *                 service:
 *                   type: string
 *                   example: plug_server
 *                 environment:
 *                   type: string
 *                   example: development
 *                 timestamp:
 *                   type: string
 *                   format: date-time
 *                 uptimeInSeconds:
 *                   type: number
 *                   example: 42
 *                 requestId:
 *                   type: string
 *                   example: 8d347a6c-6d9e-492f-a2a5-8bf9f0a48911
 *                 mode:
 *                   type: string
 *                   example: ready
 *                 checks:
 *                   type: object
 *                   properties:
 *                     envLoaded:
 *                       type: boolean
 *                     swaggerEnabled:
 *                       type: boolean
 *                     database:
 *                       type: boolean
 */
httpRouter.get(
  "/health",
  validateRequest({
    query: healthQuerySchema,
  }),
  asyncHandler(getHealth),
);
