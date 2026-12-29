import { z } from "zod";
import {
  changeDataset,
  credentialChange,
  datasetRequest,
} from "../../http/validators/datasets.validator";
const id = {
  in: "path",
  name: "id",
  required: true,
  schema: { type: "string", pattern: "^(?!(?:agents|credentials)$)[a-z][a-z0-9_-]{0,47}$" },
};
const agent = {
  in: "query",
  name: "agentId",
  required: true,
  schema: { type: "string", format: "uuid" },
};
const string = { type: "string" };
const integer = { type: "integer" };
const bool = { type: "boolean" };
const strings = { type: "array", items: string };
const object = (
  properties: Record<string, unknown>,
): { type: string; properties: Record<string, unknown> } => ({ type: "object", properties });
const list = (items: object): ReturnType<typeof object> =>
  object({ items: { type: "array", items }, total: integer });
const columns = {
  type: "array",
  items: object({ name: string, type: string, nullable: bool, scale: integer, encoding: string }),
};
const detail = object({
  agentId: string,
  id: string,
  name: string,
  description: string,
  group: string,
  schemaVersion: integer,
  readOnly: { type: "boolean", enum: [true] },
  columns,
  parameters: { type: "array", items: object({ name: string, type: string, required: bool }) },
});
const state = object({
  agentId: string,
  datasetId: string,
  template: string,
  revision: integer,
  enabled: bool,
  integrations: strings,
});
const result = object({
  columns,
  rows: { type: "array", maxItems: 1000, items: { type: "object", additionalProperties: true } },
  schemaVersion: integer,
  pagination: object({ hasMore: bool, nextCursor: { type: "string", nullable: true } }),
});
function operation(
  summary: string,
  parameters: object[],
  data: object,
  body?: z.ZodType,
  admin = false,
): Record<string, unknown> {
  return {
    summary,
    tags: ["Datasets"],
    parameters,
    security: admin ? [{ bearerAuth: [] }] : [{ datasetKey: [] }],
    ...(body
      ? {
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: z.toJSONSchema(body, { target: "openapi-3.0", io: "input" }),
              },
            },
          },
        }
      : {}),
    responses: {
      ...(body === datasetRequest
        ? {
            "429": {
              description:
                "Dataset admission or agent rate limit. Pause the import. Never replay a dispatched request automatically.",
              headers: {
                "Retry-After": {
                  description: "Minimum wait in whole seconds when the limiter provides a delay.",
                  schema: { type: "integer", minimum: 1 },
                },
              },
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } },
              },
            },
          }
        : {}),
      "200": {
        description: "Authorized result. Secrets are returned once on issue only.",
        content: {
          "application/json": { schema: object({ success: bool, requestId: string, data }) },
        },
      },
      default: {
        description:
          "400 invalid, 401 invalid credential, 403 denied, 409 revision, capability or page invalid, 410 cursor expired, 422 RPC failed, 429 throttled, 503 unavailable. Never retry automatically.",
        content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
      },
    },
  };
}
export const datasetPaths = {
  "/admin/datasets/credentials": {
    post: operation(
      "Issue or withdraw one read credential for a Client and channel",
      [],
      object({
        credentialId: string,
        credential: string,
        expiresAt: { type: "string", format: "date-time" },
      }),
      credentialChange,
      true,
    ),
  },
  "/admin/datasets/{id}": {
    get: operation("Read administrative state and revision", [id, agent], state, undefined, true),
    post: operation(
      "Register a disabled template or change one permission using current revision",
      [id],
      state,
      changeDataset,
      true,
    ),
  },
  "/datasets/agents": {
    get: operation(
      "List agents available to this credential",
      [],
      list(object({ agentId: string, name: string, available: bool })),
    ),
  },
  "/datasets": {
    get: operation(
      "List published read datasets",
      [
        agent,
        {
          name: "page",
          in: "query",
          schema: { type: "integer", minimum: 1, maximum: 1000000, default: 1 },
        },
        {
          name: "pageSize",
          in: "query",
          schema: { type: "integer", minimum: 1, maximum: 100, default: 50 },
        },
      ],
      object({ ...list(detail).properties, page: integer, pageSize: integer }),
    ),
  },
  "/datasets/{id}": { get: operation("Read a published dataset definition", [id, agent], detail) },
  "/datasets/{id}/schema": {
    get: operation("Read the versioned output schema and parameters", [id, agent], detail),
  },
  "/datasets/{id}/execute": {
    post: operation(
      "Read one page, inclusive start and exclusive end, at most 366 days. Continue only with identical filters and a fresh cursor.",
      [id],
      result,
      datasetRequest,
    ),
  },
};
