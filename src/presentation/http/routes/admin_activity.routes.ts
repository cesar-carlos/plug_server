import { Router } from "express";
import { z } from "zod";
import {
  requirePrincipalAuthAndFreshActiveAccount,
  requireRole,
} from "../middlewares/auth.middleware";
import { adminUserStatusRateLimit } from "../middlewares/rate_limit.middleware";
import { validateRequest } from "../middlewares/validate.middleware";
import { asyncHandler } from "../middlewares/async_handler";
import { listActivity, revokeDevice } from "../controllers/admin_activity.controller";
import { pwaInstallationParams } from "../validators/pwa.validator";

export const adminActivityRouter = Router();
const paging = {
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
};
adminActivityRouter.use(...requirePrincipalAuthAndFreshActiveAccount, requireRole("admin"));
/**
 * @openapi
 * /admin/activity/audit:
 *   get:
 *     summary: Admin audit metadata without event payloads
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer, minimum: 1, maximum: 10000 } }
 *       - { in: query, name: pageSize, schema: { type: integer, minimum: 1, maximum: 100 } }
 *       - { in: query, name: search, schema: { type: string, maxLength: 120 } }
 *     responses:
 *       200:
 *         description: Audit metadata
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, data]
 *               properties:
 *                 success: { type: boolean, enum: [true] }
 *                 requestId: { type: string }
 *                 data:
 *                   type: object
 *                   required: [items, total, page, pageSize]
 *                   properties:
 *                     total: { type: integer, minimum: 0 }
 *                     page: { type: integer, minimum: 1 }
 *                     pageSize: { type: integer, minimum: 1, maximum: 100 }
 *                     items:
 *                       type: array
 *                       items:
 *                         type: object
 *                         required: [id, label, status, revision]
 *                         properties:
 *                           id: { type: string }
 *                           label: { type: string }
 *                           status: { type: string }
 *                           revision: { type: string, format: date-time }
 *                           ownerId: { type: string }
 *                           agentId: { type: string }
 * /admin/activity/devices:
 *   get:
 *     summary: Admin Web Push subscriptions without credentials
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer, minimum: 1, maximum: 10000 } }
 *       - { in: query, name: pageSize, schema: { type: integer, minimum: 1, maximum: 100 } }
 *       - { in: query, name: search, schema: { type: string, format: uuid } }
 *     responses:
 *       200:
 *         description: Web Push subscriptions
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, data]
 *               properties:
 *                 success: { type: boolean, enum: [true] }
 *                 requestId: { type: string }
 *                 data:
 *                   type: object
 *                   required: [items, total, page, pageSize]
 *                   properties:
 *                     total: { type: integer, minimum: 0 }
 *                     page: { type: integer, minimum: 1 }
 *                     pageSize: { type: integer, minimum: 1, maximum: 100 }
 *                     items:
 *                       type: array
 *                       items:
 *                         type: object
 *                         required: [id, label, status, revision, ownerId]
 *                         properties:
 *                           id: { type: string }
 *                           label: { type: string }
 *                           status: { type: string, enum: [subscribed] }
 *                           revision: { type: string, format: date-time }
 *                           ownerId: { type: string }
 * /admin/activity/devices/{installationId}/revoke:
 *   post:
 *     summary: Admin revoke the last observed subscription and cancel queued deliveries
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: installationId, required: true, schema: { type: string, format: uuid } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [clientId, revision]
 *             properties:
 *               clientId: { type: string, format: uuid }
 *               revision: { type: string, format: date-time }
 *     responses:
 *       204: { description: Revoked }
 *       409: { description: Subscription changed }
 */
adminActivityRouter.get(
  "/audit",
  validateRequest({
    query: z.strictObject({ ...paging, search: z.string().trim().min(1).max(120).optional() }),
  }),
  asyncHandler(listActivity("audit")),
);
adminActivityRouter.get(
  "/devices",
  validateRequest({ query: z.strictObject({ ...paging, search: z.uuid().optional() }) }),
  asyncHandler(listActivity("devices")),
);
adminActivityRouter.post(
  "/devices/:installationId/revoke",
  adminUserStatusRateLimit,
  validateRequest({
    params: pwaInstallationParams,
    body: z.strictObject({ clientId: z.uuid(), revision: z.iso.datetime({ precision: 3 }) }),
  }),
  asyncHandler(revokeDevice),
);
