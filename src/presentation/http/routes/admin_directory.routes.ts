import { Router, type RequestHandler } from "express";
import {
  decideRegistration,
  listDirectory,
  reactivateAgent,
  transferAgent,
} from "../controllers/admin_directory.controller";
import { asyncHandler } from "../middlewares/async_handler";
import {
  requirePrincipalAuthAndFreshActiveAccount,
  requireRole,
} from "../middlewares/auth.middleware";
import { adminUserStatusRateLimit } from "../middlewares/rate_limit.middleware";
import { validateRequest } from "../middlewares/validate.middleware";
import {
  directoryAgent,
  directoryDecision,
  directoryQuery,
  directoryRevision,
  directoryTransfer,
  directoryUser,
} from "../validators/admin_directory.validator";

export const adminDirectoryRouter = Router();
const restricted: RequestHandler[] = [
  (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  },
  ...requirePrincipalAuthAndFreshActiveAccount,
  requireRole("admin"),
];
const protectedWrite: RequestHandler[] = [
  ...restricted,
  (req, res, next) => adminUserStatusRateLimit(req, res, next),
];

/**
 * @openapi
 * /admin/directory:
 *   get:
 *     summary: List accounts, pending registrations or installations for an active hub administrator
 *     tags: [Admin]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - {name: kind, in: query, required: true, schema: {type: string, enum: [users, clients, registrations, agents]}}
 *       - {name: page, in: query, schema: {type: integer, minimum: 1, maximum: 1000000, default: 1}}
 *       - {name: pageSize, in: query, schema: {type: integer, minimum: 1, maximum: 100, default: 25}}
 *       - {name: search, in: query, schema: {type: string, maxLength: 100}}
 *     responses:
 *       200:
 *         description: Current page, including an opaque revision required for writes
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, data]
 *               properties:
 *                 success: {type: boolean, enum: [true]}
 *                 requestId: {type: string}
 *                 data:
 *                   type: object
 *                   required: [items, total, page, pageSize]
 *                   properties:
 *                     total: {type: integer}
 *                     page: {type: integer}
 *                     pageSize: {type: integer}
 *                     items:
 *                       type: array
 *                       items:
 *                         type: object
 *                         required: [id, label, status, revision]
 *                         properties:
 *                           id: {type: string}
 *                           label: {type: string}
 *                           status: {type: string, enum: [pending, active, rejected, blocked, inactive]}
 *                           revision: {type: string, pattern: '^[0-9a-f]{64}$'}
 *                           ownerId: {type: string}
 *       403: {description: Hub administrator required}
 *       503: {description: PostgreSQL required}
 * /admin/registrations/{userId}/decision:
 *   post:
 *     summary: Decide one current User registration, consuming the concurrent email link
 *     tags: [Admin]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - {name: userId, in: path, required: true, schema: {type: string, format: uuid}}
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             required: [revision, decision]
 *             properties:
 *               revision: {type: string, pattern: '^[0-9a-f]{64}$'}
 *               decision: {type: string, enum: [approve, reject]}
 *     responses:
 *       204: {description: Decision committed}
 *       403: {description: Hub administrator required}
 *       409: {description: Registration changed, expired or already decided}
 * /admin/agents/{agentId}/transfer:
 *   post:
 *     summary: Transfer an inactive offline agent and revoke previous access and installation
 *     tags: [Admin]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - {name: agentId, in: path, required: true, schema: {type: string, format: uuid}}
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             required: [revision, newOwnerId]
 *             properties:
 *               revision: {type: string, pattern: '^[0-9a-f]{64}$'}
 *               newOwnerId: {type: string, format: uuid}
 *     responses:
 *       204: {description: Transferred, requires reactivation and recovery at the installation}
 *       403: {description: Hub administrator required}
 *       409: {description: Revision changed, active installation or invalid owner}
 * /admin/agents/{agentId}/reactivate:
 *   post:
 *     summary: Reactivate an offline inactive agent belonging to an active User
 *     tags: [Admin]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - {name: agentId, in: path, required: true, schema: {type: string, format: uuid}}
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             required: [revision]
 *             properties:
 *               revision: {type: string, pattern: '^[0-9a-f]{64}$'}
 *     responses:
 *       204: {description: Agent active}
 *       403: {description: Hub administrator required}
 *       409: {description: Revision changed, active installation or invalid owner}
 */
adminDirectoryRouter.get(
  "/directory",
  ...restricted,
  validateRequest({ query: directoryQuery }),
  asyncHandler(listDirectory),
);
adminDirectoryRouter.post(
  "/registrations/:userId/decision",
  ...protectedWrite,
  validateRequest({ params: directoryUser, body: directoryDecision }),
  asyncHandler(decideRegistration),
);
adminDirectoryRouter.post(
  "/agents/:agentId/transfer",
  ...protectedWrite,
  validateRequest({ params: directoryAgent, body: directoryTransfer }),
  asyncHandler(transferAgent),
);
adminDirectoryRouter.post(
  "/agents/:agentId/reactivate",
  ...protectedWrite,
  validateRequest({ params: directoryAgent, body: directoryRevision }),
  asyncHandler(reactivateAgent),
);
