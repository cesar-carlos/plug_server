import { z } from "zod";
export const directoryQuery = z
  .object({
    kind: z.enum(["users", "clients", "registrations", "agents"]),
    page: z.coerce.number().int().positive().max(1000000).default(1),
    pageSize: z.coerce.number().int().positive().max(100).default(25),
    search: z.string().trim().max(100).optional(),
  })
  .strict();
export const directoryUser = z.object({ userId: z.string().uuid() }).strict();
export const directoryAgent = z.object({ agentId: z.string().uuid() }).strict();
export const directoryRevision = z
  .object({ revision: z.string().regex(/^[0-9a-f]{64}$/) })
  .strict();
export const directoryDecision = directoryRevision.extend({
  decision: z.enum(["approve", "reject"]),
});
export const directoryTransfer = directoryRevision.extend({ newOwnerId: z.string().uuid() });
