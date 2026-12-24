import { Router } from "express";
import { asyncHandler } from "../middlewares/async_handler";
import {
  requireAuthAndActiveAccount,
  requireAuthAndActiveAccountSnapshot,
  requireRole,
} from "../middlewares/auth.middleware";
import { validateRequest } from "../middlewares/validate.middleware";
import {
  agentIdParamSchema,
  catalogScopeQuerySchema,
  listAgentsQuerySchema,
} from "../validators/agent_catalog.validator";
import { listAgents, getAgent, deactivateAgent } from "../controllers/agent_catalog.controller";

export const agentCatalogRouter = Router();

/**
 * @openapi
 * /agents/catalog:
 *   get:
 *     summary: List agents in the catalog
 *     description: >
 *       Personal scope lists only agents linked to the authenticated owner, including when that user is Admin.
 *       Global scope is Admin only. Pagination totals apply after the effective scope. Same filters apply to both.
 *     tags: [Agent catalog]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [active, inactive]
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *           maxLength: 120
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
 *         description: >
 *           personal restricts totals and pages to the authenticated owner's
 *           linked agents even when that user is Admin. global is Admin only.
 *           Omitted keeps the previous default (Admin global, User personal).
 *     responses:
 *       200:
 *         description: List of catalog agents
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/PaginatedAgentCatalogResponse'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
agentCatalogRouter.get(
  "/",
  ...requireAuthAndActiveAccountSnapshot,
  validateRequest({ query: listAgentsQuerySchema }),
  asyncHandler(listAgents),
);

/**
 * @openapi
 * /agents/catalog/{agentId}:
 *   get:
 *     summary: Get one catalog agent by id
 *     description: >
 *       Admins can read any catalog record. Non-admins receive 403 if the agent is not linked to their account
 *       (including inactive agents they are linked to).
 *     tags: [Agent catalog]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: agentId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: query
 *         name: scope
 *         schema:
 *           type: string
 *           enum: [personal, global]
 *         description: personal never expands by Admin role. global is Admin only.
 *     responses:
 *       200:
 *         description: Agent found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [agent]
 *               properties:
 *                 agent:
 *                   $ref: '#/components/schemas/AgentCatalogRecord'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 */
agentCatalogRouter.get(
  "/:agentId",
  ...requireAuthAndActiveAccountSnapshot,
  validateRequest({ params: agentIdParamSchema, query: catalogScopeQuerySchema }),
  asyncHandler(getAgent),
);

/**
 * @openapi
 * /agents/catalog/{agentId}:
 *   delete:
 *     summary: Deactivate agent (logical delete)
 *     description: Admin only. Sets status to `inactive`; record and bindings remain.
 *     tags: [Agent catalog]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: agentId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Agent deactivated
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [agent]
 *               properties:
 *                 agent:
 *                   $ref: '#/components/schemas/AgentCatalogRecord'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 */
agentCatalogRouter.delete(
  "/:agentId",
  ...requireAuthAndActiveAccount,
  requireRole("admin"),
  validateRequest({ params: agentIdParamSchema }),
  asyncHandler(deactivateAgent),
);
