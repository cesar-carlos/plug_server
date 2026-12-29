import { z } from "zod";
import { channels, templates } from "../../../domain/ports/dataset.port";
import { sourceDiscoveryParamsSchema } from "../../../shared/validators/source_discovery";
const agentId = z.uuid();
const positive = z.number().int().positive().max(2147483647);
const datasetId = z.string().regex(/^(?!(?:agents|credentials)$)[a-z][a-z0-9_-]{0,47}$/);
const common = { agentId, revision: positive };
const channel = z.enum(channels);
const clientId = z.uuid();
const credentialId = z.uuid();
export const credentialChange = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("issue"), channel, clientId }),
  z.strictObject({ kind: z.literal("withdraw"), credentialId }),
]);
export const changeDataset = z.discriminatedUnion("kind", [
  z.strictObject({
    agentId,
    revision: positive.or(z.literal(0)),
    kind: z.literal("register"),
    template: z.enum(templates),
    database: sourceDiscoveryParamsSchema.shape.database.refine((s) => s.trim() === s),
    dialect: z.enum(["sybase", "mssql", "postgres"]),
    identityHash: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.strictObject({ ...common, kind: z.literal("enable"), enabled: z.boolean() }),
  z.strictObject({ ...common, kind: z.literal("publish"), channel, enabled: z.boolean() }),
  z.strictObject({
    ...common,
    kind: z.literal("grant"),
    credentialId,
    company: positive,
    branch: positive,
  }),
  z.strictObject({ ...common, kind: z.literal("revoke"), credentialId }),
]);
export const datasetScope = z.strictObject({ agentId });
export const catalogQuery = z.strictObject({
  agentId,
  page: z.coerce.number().int().positive().max(1000000).default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(50),
});
export const emptyQuery = z.strictObject({});
export const datasetKey = z.strictObject({ id: datasetId });
export const datasetReadTarget = z
  .object({ params: datasetKey, body: datasetScope.strip() })
  .transform(({ params, body }) => ({ agentId: body.agentId, datasetId: params.id }));
const maxPeriod = 366 * 86400000;
export const datasetRequest = z.strictObject({
  agentId,
  parameters: z
    .strictObject({
      CodEmpresa: positive,
      CodFilial: positive.optional(),
      DataInicial: z.iso.date(),
      DataFinal: z.iso.date(),
    })
    .refine(
      (p) =>
        p.DataInicial < p.DataFinal &&
        Date.parse(p.DataFinal) - Date.parse(p.DataInicial) <= maxPeriod,
      "Expected a positive period of at most 366 days",
    ),
  pagination: z.strictObject({
    pageSize: z.number().int().positive().max(1000),
    cursor: z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/)
      .nullish(),
  }),
});
