import { z } from "zod";
import { sqlDescribeQueryParamsSchema } from "../../../shared/validators/agent_command";
import {
  sqlColumnMetadataSchema,
  sqlDescribeQueryResultSchema,
} from "../../../shared/validators/sql_query_metadata";
import {
  sourceSchemaParamsSchema,
  sourceSchemaResultSchema,
  expectedStructureSchema,
} from "../../../shared/validators/source_schema";
import {
  sourceDiscoveryParamsSchema,
  expectedSourceSchema,
  sourceDiscoveryResultSchema,
} from "../../../shared/validators/source_discovery";
export const sourceDiscoveryBridgeSchemas = {
  SqlColumnMetadata: z.toJSONSchema(sqlColumnMetadataSchema, { target: "openapi-3.0" }),
  SqlDescribeQueryParams: z.toJSONSchema(sqlDescribeQueryParamsSchema, {
    target: "openapi-3.0",
    unrepresentable: "any",
  }),
  SqlDescribeQueryResult: z.toJSONSchema(sqlDescribeQueryResultSchema, { target: "openapi-3.0" }),
  RpcSqlDescribeQueryCommand: {
    type: "object",
    required: ["method", "params", "id"],
    description:
      "Individual request only. Requires sqlDescribeQuery v1. The agent returns metadata without executing the supplied SQL.",
    properties: {
      method: { type: "string", enum: ["sql.describeQuery"] },
      id: { oneOf: [{ type: "string", pattern: "\\S" }, { type: "number" }] },
      params: { $ref: "#/components/schemas/SqlDescribeQueryParams" },
    },
  },
  SqlReadOnlyOption: {
    type: "boolean",
    enum: [true],
    description:
      "Opt-in sqlReadOnly v1. Requires a single request with explicit id, database and client_token. No idempotency_key, token aliases, multi_result or prefer_db_streaming. Omit for legacy execution.",
  },
  ExpectedStructure: z.toJSONSchema(expectedStructureSchema, { target: "openapi-3.0" }),
  SourceSchemaParams: z.toJSONSchema(sourceSchemaParamsSchema, { target: "openapi-3.0" }),
  SourceSchemaResult: z.toJSONSchema(sourceSchemaResultSchema, { target: "openapi-3.0" }),
  RpcSourceSchemaCommand: {
    type: "object",
    required: ["method", "params"],
    properties: {
      method: { type: "string", enum: ["sql.describeSchema"] },
      params: { $ref: "#/components/schemas/SourceSchemaParams" },
    },
  },
  ExpectedSource: z.toJSONSchema(expectedSourceSchema, { target: "openapi-3.0" }),
  SourceDiscoveryParams: z.toJSONSchema(sourceDiscoveryParamsSchema, { target: "openapi-3.0" }),
  SourceDiscoveryResult: z.toJSONSchema(sourceDiscoveryResultSchema, { target: "openapi-3.0" }),
  RpcSourceDiscoveryCommand: {
    type: "object",
    required: ["method", "params"],
    additionalProperties: true,
    properties: {
      jsonrpc: { type: "string", enum: ["2.0"] },
      id: { oneOf: [{ type: "string" }, { type: "number" }] },
      method: { type: "string", enum: ["sql.describeSource"] },
      params: { $ref: "#/components/schemas/SourceDiscoveryParams" },
    },
  },
};
