import { legacyArray } from "../../../shared/validators/legacy_array";
import { z } from "zod";
import { registrationOpaqueTokenSchema, uuidSchema } from "../../../shared/validators/schemas";

const booleanQuerySchema = z
  .enum(["true", "false"])
  .transform((value) => value === "true")
  .or(z.boolean());

export const clientAgentIdsBodySchema = z.object({
  agentIds: legacyArray(uuidSchema).min(1).max(100),
});

export const requestAgentIdsSchema = clientAgentIdsBodySchema.extend({
  firstOnly: z.boolean().optional(),
});
export type RequestAgentIds = z.infer<typeof requestAgentIdsSchema>;
export const retryAccessBodySchema = z
  .union([
    z.strictObject({
      agentId: uuidSchema,
      action: z.enum(["resend", "reopen"]),
      expectedStatus: z.enum(["pending", "approved", "rejected", "revoked", "expired"]),
      expectedRevision: z.number().int().positive(),
    }),
    z.strictObject({}).transform(() => undefined),
  ])
  .optional();
export type RetryAccessBody = z.infer<typeof retryAccessBodySchema>;
export type ClientAgentIdsBody = z.infer<typeof clientAgentIdsBodySchema>;

export const clientAgentIdParamSchema = z.object({
  agentId: uuidSchema,
});

export type ClientAgentIdParam = z.infer<typeof clientAgentIdParamSchema>;

export const clientAgentAccessRequestIdParamSchema = z.object({
  requestId: uuidSchema,
});

export type ClientAgentAccessRequestIdParam = z.infer<typeof clientAgentAccessRequestIdParamSchema>;

export const clientListAgentsQuerySchema = z.object({
  status: z.enum(["active", "inactive"]).optional(),
  search: z.string().max(120).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  refresh: booleanQuerySchema.optional(),
});

export type ClientListAgentsQuery = z.infer<typeof clientListAgentsQuerySchema>;

export const clientListAgentAccessRequestsQuerySchema = z.object({
  agentId: uuidSchema.optional(),
  status: z.enum(["pending", "approved", "rejected", "expired", "revoked"]).optional(),
  search: z.string().max(120).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

export type ClientListAgentAccessRequestsQuery = z.infer<
  typeof clientListAgentAccessRequestsQuerySchema
>;

export const clientAccessReviewTokenQuerySchema = z.object({
  token: registrationOpaqueTokenSchema,
});

export type ClientAccessReviewTokenQuery = z.infer<typeof clientAccessReviewTokenQuerySchema>;

export const decisionProof = {
  attemptId: z.string().uuid().optional(),
  expectedRevision: z.number().int().positive().max(2147483647).optional(),
  publicRef: z.string().uuid().optional(),
};

export const clientAccessApproveBodySchema = z.object({
  ...decisionProof,
  token: registrationOpaqueTokenSchema,
});

export type ClientAccessApproveBody = z.infer<typeof clientAccessApproveBodySchema>;

export const clientAccessRejectBodySchema = z.object({
  ...decisionProof,
  token: registrationOpaqueTokenSchema,
  reason: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().trim().max(500).optional(),
  ),
});

export type ClientAccessRejectBody = z.infer<typeof clientAccessRejectBodySchema>;

/**
 * Body for `PUT /api/v1/client/me/agents/{agentId}/client-token`.
 *
 * - `clientToken: string` — store/replace the per-(client, agent) bearer
 *   token. 1..512 chars to mirror the SQL bridge token validator and the DB
 *   column width (`client_agent_accesses.client_token VARCHAR(512)`).
 * - `clientToken: null` — explicitly clear the stored token.
 *
 * Empty strings are normalized to `null` so the client can post an emptied
 * input field from a form without a 400.
 */
export const clientAgentTokenBodySchema = z.object({
  clientToken: z.preprocess(
    (value) => {
      if (typeof value === "string" && value.trim() === "") {
        return null;
      }
      return value;
    },
    z.union([z.null(), z.string().min(1).max(512)]),
  ),
});

export type ClientAgentTokenBody = z.infer<typeof clientAgentTokenBodySchema>;
