import { z } from "zod";
import { H03_GRANT_ACTIONS } from "../../../domain/management/grant_actions";

const id = z.string().uuid();
export const managementGrantId = z.strictObject({ id });
export const managementIssue = z
  .strictObject({
    attemptId: id,
    profile: z.enum(["client", "owner", "admin"]),
    personaId: id.nullable(),
    actions: z.array(z.enum(H03_GRANT_ACTIONS)).min(1).max(H03_GRANT_ACTIONS.length),
    agentIds: z.array(id).max(100),
    bindingRevision: z.number().int().positive().max(2147483647),
    expiresAt: z
      .string()
      .datetime()
      .transform((text) => new Date(text)),
  })
  .refine(
    (input) =>
      new Set(input.actions).size === input.actions.length &&
      new Set(input.agentIds).size === input.agentIds.length &&
      (input.profile === "client"
        ? input.personaId !== null &&
          !input.actions.some((a) =>
            ["preparar_decisao", "consultar_clientes", "consultar_vinculos"].includes(a),
          )
        : input.personaId === null &&
          input.actions.every(
            (action) =>
              action === "consultar" ||
              action === "preparar_decisao" ||
              (input.profile === "owner" &&
                input.actions.includes("consultar") &&
                (action === "consultar_clientes" || action === "consultar_vinculos")),
          )),
  );
export const managementPage = z.strictObject({
  offset: z.coerce.number().int().nonnegative().max(2147483647).default(0),
  limit: z.coerce.number().int().positive().max(100).default(25),
});
export const managementReadHeaders = z.object({
  "x-mcp-review-request": id.optional(),
  "x-mcp-attempt-id": id.optional(),
  "x-mcp-approved-request": id.optional(),
  "x-mcp-agent-ids": z
    .string()
    .max(3699)
    .transform((value) => value.split(","))
    .pipe(
      z
        .array(id)
        .min(1)
        .max(100)
        .refine((ids) => new Set(ids).size === ids.length),
    )
    .optional(),
});
export const managementHeaders = z.object({
  authorization: z.string().regex(/^Bearer mgv1_[A-Za-z0-9_-]{43}$/),
  "x-mcp-grant-id": id,
  "x-mcp-persona-id": id.optional(),
});
export type ManagementIssue = z.infer<typeof managementIssue>;
export type ManagementPage = z.infer<typeof managementPage>;

export const managementCommand = z.union([
  z.strictObject({
    attemptId: id,
    agentId: id,
    action: z.enum(["primeiro_pedido_selecionados", "primeiro_pedido_novo_id"]),
  }),
  z.strictObject({
    attemptId: id,
    agentId: id,
    action: z.enum(["reenviar", "reabrir"]),
    requestId: id,
    expectedRevision: z.number().int().positive().max(2147483647),
  }),
]);
export type ManagementCommand = z.infer<typeof managementCommand>;
