import {
  actionIoConfigurationSchema,
  actionIoSendInputParamsSchema,
  actionIoCloseInputParamsSchema,
  actionIoGetInputStatusParamsSchema,
  actionIoReadParamsSchema,
  actionCatalogParamsSchema,
  actionIoFindExecutionParamsSchema,
} from "./action_io";
import { traceParentSchema, traceStateSchema } from "./rpc_trace_context";
import { legacyArray } from "./legacy_array";
/**
 * Transport-agnostic schemas for agent RPC commands.
 * Used by HTTP validators and Socket consumer handlers.
 */

import { z } from "zod";
import { sourceSchemaParamsSchema, expectedStructureSchema } from "./source_schema";
import { sourceDiscoveryParamsSchema, expectedSourceSchema } from "./source_discovery";
import {
  protectedInsertParamsSchema,
  protectedBatchParamsSchema,
  sqlOperationExecuteParamsSchema,
  sqlOperationReferenceParamsSchema,
} from "./sql_operation";

import { env } from "../config/env";
import { HUB_MAX_BATCH_SIZE, HUB_MAX_ROWS } from "../constants/agent_transport_contract";
import { nonEmptyStringSchema } from "./schemas";

// Keep non-blank ids opaque. Blank strings otherwise collapse to notifications at dispatch.
const jsonRpcIdSchema = z.union([z.string().min(1).regex(/\S/), z.number().finite(), z.null()]);
const rpcTimestampSchema = z.string().datetime({ offset: true });
const rpcEnvelopeText = z.string().trim().min(1);
const rpcMetaSchema = z
  .object({
    trace_id: rpcEnvelopeText.optional(),
    traceparent: traceParentSchema.optional(),
    tracestate: traceStateSchema.optional(),
    request_id: rpcEnvelopeText.optional(),
    agent_id: rpcEnvelopeText.optional(),
    timestamp: rpcTimestampSchema.optional(),
    /**
     * Accepted on bridge ingress for backward compatibility, but stripped before
     * forwarding to the agent. `socket_communication_standard.md` (v2.11,
     * "Nota operacional (largura de banda)" and "Limitacoes e observacoes do
     * estado atual") states the agent does NOT support per-request compression
     * overrides via `meta`; outbound `PayloadFrame` compression follows the
     * negotiated session policy instead.
     */
    outbound_compression: z.enum(["none", "gzip", "auto"]).optional(),
  })
  .passthrough();
const rpcEnvelopeExtensionsSchema = z.object({
  api_version: rpcEnvelopeText.optional(),
  meta: rpcMetaSchema.optional(),
});

const tokenCarrierSchema = z.object({
  client_token: nonEmptyStringSchema.optional(),
  clientToken: nonEmptyStringSchema.optional(),
  auth: nonEmptyStringSchema.optional(),
});

/** Maximum allowed value for options.max_rows, aligned with plug_agente negotiated limits. */
export const AGENT_MAX_ROWS_LIMIT = HUB_MAX_ROWS;
/** Maximum commands allowed in JSON-RPC batch. */
export const AGENT_MAX_BATCH_SIZE_LIMIT = HUB_MAX_BATCH_SIZE;

/** Maximum allowed value for options.timeout_ms (5 minutes). */
export const AGENT_TIMEOUT_MS_LIMIT = 300_000;

/** Maximum allowed value for options.page_size and body.pagination.pageSize. */
export const AGENT_PAGE_SIZE_LIMIT = 50_000;

/** Max UTF-8 bytes for a single SQL string (logical JSON-RPC before PayloadFrame). */
export const AGENT_SQL_MAX_UTF8_BYTES = 1 * 1024 * 1024;

/** Max UTF-8 bytes for JSON-serialized named `params` on `sql.execute` / batch command items. */
export const AGENT_SQL_NAMED_PARAMS_JSON_MAX_BYTES = 2 * 1024 * 1024;

/** Max UTF-8 bytes for serialized `params` on `rpc.discover`. */
export const AGENT_RPC_DISCOVER_PARAMS_JSON_MAX_BYTES = 64 * 1024;
/** Max UTF-8 bytes for serialized token-carrier `params` (`agent.getHealth`, `agent.getProfile`, `client_token.getPolicy`). */
export const AGENT_CLIENT_TOKEN_CARRIER_PARAMS_JSON_MAX_BYTES = 64 * 1024;
/** Max UTF-8 bytes exposed per output stream in `agent.action.getExecution`. */
export const AGENT_ACTION_GET_EXECUTION_MAX_OUTPUT_BYTES = 524_288;
/** Max rows accepted by the hub for one `sql.bulkInsert` RPC. */
export const AGENT_SQL_BULK_INSERT_MAX_ROWS = env.agentSqlBulkInsertMaxRows;
/** Max UTF-8 bytes for serialized `sql.bulkInsert.params` before PayloadFrame encoding. */
export const AGENT_SQL_BULK_INSERT_MAX_JSON_BYTES = env.agentSqlBulkInsertMaxJsonBytes;

/**
 * @deprecated Use {@link AGENT_CLIENT_TOKEN_CARRIER_PARAMS_JSON_MAX_BYTES} (same value).
 * Kept for backward compatibility with imports of the previous name.
 */
export const AGENT_GET_PROFILE_PARAMS_JSON_MAX_BYTES =
  AGENT_CLIENT_TOKEN_CARRIER_PARAMS_JSON_MAX_BYTES;

const utf8ByteLength = (value: string): number => Buffer.byteLength(value, "utf8");

const refineSqlTextAndNamedParams = (
  sql: string,
  params: Record<string, unknown> | undefined,
  ctx: z.RefinementCtx,
  pathPrefix: (string | number)[],
): void => {
  if (utf8ByteLength(sql) > AGENT_SQL_MAX_UTF8_BYTES) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [...pathPrefix, "sql"],
      message: `SQL text exceeds max UTF-8 size (${AGENT_SQL_MAX_UTF8_BYTES} bytes)`,
    });
  }
  if (params === undefined) {
    return;
  }
  let encoded: string;
  try {
    encoded = JSON.stringify(params);
  } catch {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [...pathPrefix, "params"],
      message: "`params` must be JSON-serializable",
    });
    return;
  }
  if (utf8ByteLength(encoded) > AGENT_SQL_NAMED_PARAMS_JSON_MAX_BYTES) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [...pathPrefix, "params"],
      message: `Named params JSON exceeds max UTF-8 size (${AGENT_SQL_NAMED_PARAMS_JSON_MAX_BYTES} bytes)`,
    });
  }
};

export const sqlExecuteOptionsSchema = z
  .object({
    read_only: z.literal(true).optional(),
    timeout_ms: z.number().int().positive().max(AGENT_TIMEOUT_MS_LIMIT).optional(),
    max_rows: z.number().int().positive().max(AGENT_MAX_ROWS_LIMIT).optional(),
    page: z.number().int().positive().optional(),
    page_size: z.number().int().positive().max(AGENT_PAGE_SIZE_LIMIT).optional(),
    cursor: nonEmptyStringSchema.optional(),
    execution_mode: z.enum(["managed", "preserve"]).optional(),
    preserve_sql: z.boolean().optional(),
    multi_result: z.boolean().optional(),
    prefer_db_streaming: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const hasPage = value.page !== undefined || value.page_size !== undefined;
    const hasPageAndSize = value.page !== undefined && value.page_size !== undefined;
    const hasCursor = value.cursor !== undefined;
    const hasPagination = hasPage || hasCursor;
    const isPreserve = value.execution_mode === "preserve" || value.preserve_sql === true;

    if (hasPage && !hasPageAndSize) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["page"],
        message: "`page` and `page_size` must be sent together",
      });
    }

    if (hasCursor && hasPage) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["cursor"],
        message: "`cursor` cannot be combined with `page`/`page_size`",
      });
    }

    if (value.multi_result === true && hasPagination) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["multi_result"],
        message: "`multi_result` cannot be combined with pagination",
      });
    }

    if (isPreserve && hasPagination) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["execution_mode"],
        message:
          "`execution_mode: preserve` and `preserve_sql` cannot be combined with `page`, `page_size` or `cursor`",
      });
    }

    if (value.execution_mode === "managed" && value.preserve_sql === true) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["execution_mode"],
        message: "`execution_mode: managed` cannot be combined with `preserve_sql: true`",
      });
    }
  });

export const sqlDescribeQueryParamsSchema = sourceDiscoveryParamsSchema
  .extend({
    sql: z.string().regex(/\S/),
    params: z.record(z.string(), z.unknown()).optional(),
    expectedSource: expectedSourceSchema.optional(),
    expectedStructure: expectedStructureSchema.optional(),
  })
  .superRefine((value, ctx) => {
    refineSqlTextAndNamedParams(value.sql, value.params, ctx, []);
    if (!value.client_token.trim() || !value.database.trim()) {
      ctx.addIssue({
        code: "custom",
        message: "Query description requires a database and client_token",
      });
    }
    if (value.expectedStructure && !value.expectedSource)
      ctx.addIssue({
        code: "custom",
        path: ["expectedStructure"],
        message: "Structure verification requires expectedSource.",
      });
  });

const sqlExecuteParamsSchema = z
  .object({
    sql: nonEmptyStringSchema,
    expectedSource: expectedSourceSchema.optional(),
    expectedStructure: expectedStructureSchema.optional(),
    params: z.record(z.string(), z.unknown()).optional(),
    options: sqlExecuteOptionsSchema.optional(),
    idempotency_key: nonEmptyStringSchema.optional(),
    database: nonEmptyStringSchema.optional(),
  })
  .merge(tokenCarrierSchema)
  .superRefine((value, ctx) => {
    refineSqlTextAndNamedParams(value.sql, value.params, ctx, []);
    if (value.options?.read_only) {
      if (
        !value.sql ||
        !value.client_token ||
        value.client_token.length > 8192 ||
        !sourceDiscoveryParamsSchema.shape.database.safeParse(value.database).success ||
        value.idempotency_key !== undefined ||
        value.auth !== undefined ||
        value.clientToken !== undefined
      ) {
        ctx.addIssue({
          code: "custom",
          message:
            "Read-only execution requires SQL, database, client_token and no aliases or idempotency key",
        });
      }
      if (value.options.multi_result || value.options.prefer_db_streaming) {
        ctx.addIssue({
          code: "custom",
          path: ["options"],
          message: "Read-only v1 requires a single materialized result",
        });
      }
    }
    if (value.expectedStructure && !value.expectedSource)
      ctx.addIssue({
        code: "custom",
        path: ["expectedStructure"],
        message: "Structure verification requires expectedSource.",
      });
    if (value.options?.multi_result === true && value.params !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["options", "multi_result"],
        message: "`multi_result` cannot be combined with named `params`",
      });
    }
  })
  .strict();

const sqlExecuteBatchCommandItemSchema = z
  .object({
    sql: nonEmptyStringSchema,
    params: z.record(z.string(), z.unknown()).optional(),
    execution_order: z.number().int().min(0).optional(),
  })
  .strict()
  .superRefine((item, ctx) => {
    refineSqlTextAndNamedParams(item.sql, item.params, ctx, []);
  });

const sqlExecuteBatchOptionsSchema = z
  .object({
    timeout_ms: z.number().int().positive().max(AGENT_TIMEOUT_MS_LIMIT).optional(),
    max_rows: z.number().int().positive().max(AGENT_MAX_ROWS_LIMIT).optional(),
    transaction: z.boolean().optional(),
    max_parallel_read_only_batch_items: z.number().int().positive().optional(),
  })
  .strict();

const sqlExecuteBatchParamsSchema = z
  .object({
    commands: legacyArray(sqlExecuteBatchCommandItemSchema).min(1).max(AGENT_MAX_BATCH_SIZE_LIMIT),
    options: sqlExecuteBatchOptionsSchema.optional(),
    idempotency_key: nonEmptyStringSchema.optional(),
    database: nonEmptyStringSchema.optional(),
  })
  .merge(tokenCarrierSchema)
  .strict();

const sqlBulkInsertColumnSchema = z
  .object({
    name: nonEmptyStringSchema,
    type: z.enum(["i32", "i64", "text", "decimal", "binary", "timestamp"]),
    nullable: z.boolean().optional(),
    max_len: z.number().int().min(0).optional(),
  })
  .strict();

const sqlBulkInsertOptionsSchema = z
  .object({
    timeout_ms: z.number().int().positive().max(AGENT_TIMEOUT_MS_LIMIT).optional(),
  })
  .strict();

const sqlBulkInsertParamsSchema = z
  .object({
    table: nonEmptyStringSchema,
    columns: z.array(sqlBulkInsertColumnSchema).min(1),
    rows: legacyArray(z.array(z.unknown())).min(1).max(AGENT_SQL_BULK_INSERT_MAX_ROWS),
    idempotency_key: nonEmptyStringSchema.optional(),
    options: sqlBulkInsertOptionsSchema.optional(),
    database: nonEmptyStringSchema.optional(),
  })
  .merge(tokenCarrierSchema)
  .strict()
  .superRefine((value, ctx) => {
    let encoded: string;
    try {
      encoded = JSON.stringify(value);
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [],
        message: "`sql.bulkInsert.params` must be JSON-serializable",
      });
      return;
    }
    if (utf8ByteLength(encoded) > AGENT_SQL_BULK_INSERT_MAX_JSON_BYTES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [],
        message: `sql.bulkInsert params exceed max UTF-8 size (${AGENT_SQL_BULK_INSERT_MAX_JSON_BYTES} bytes); split rows into smaller batches`,
      });
    }

    const columnCount = value.columns.length;
    value.rows.forEach((row, index) => {
      if (row.length !== columnCount) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["rows", index],
          message: "Each row must have the same length as `columns`",
        });
      }
    });
  });

const sqlCancelParamsSchema = z
  .object({
    execution_id: nonEmptyStringSchema.optional(),
    request_id: nonEmptyStringSchema.optional(),
  })
  .merge(tokenCarrierSchema)
  .strict()
  .superRefine((value, ctx) => {
    const hasExecutionId = value.execution_id !== undefined;
    const hasRequestId = value.request_id !== undefined;

    if (!hasExecutionId && !hasRequestId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["execution_id"],
        message: "Provide at least one of `execution_id` or `request_id`",
      });
    }
  });

const sqlExecuteCommandSchema = z
  .object({
    jsonrpc: z.literal("2.0").default("2.0"),
    method: z.literal("sql.execute"),
    id: jsonRpcIdSchema.optional(),
    params: sqlExecuteParamsSchema,
  })
  .merge(rpcEnvelopeExtensionsSchema)
  .passthrough();

const sqlExecuteBatchCommandSchema = z
  .object({
    jsonrpc: z.literal("2.0").default("2.0"),
    method: z.literal("sql.executeBatch"),
    id: jsonRpcIdSchema.optional(),
    params: z.union([sqlExecuteBatchParamsSchema, protectedBatchParamsSchema]),
  })
  .merge(rpcEnvelopeExtensionsSchema)
  .passthrough();

const sqlBulkInsertCommandSchema = z
  .object({
    jsonrpc: z.literal("2.0").default("2.0"),
    method: z.literal("sql.bulkInsert"),
    id: jsonRpcIdSchema.optional(),
    params: z.union([sqlBulkInsertParamsSchema, protectedInsertParamsSchema]),
  })
  .merge(rpcEnvelopeExtensionsSchema)
  .passthrough();

const sqlCancelCommandSchema = z
  .object({
    jsonrpc: z.literal("2.0").default("2.0"),
    method: z.literal("sql.cancel"),
    id: jsonRpcIdSchema.optional(),
    params: sqlCancelParamsSchema,
  })
  .merge(rpcEnvelopeExtensionsSchema)
  .passthrough();

const rpcDiscoverCommandSchema = z
  .object({
    jsonrpc: z.literal("2.0").default("2.0"),
    method: z.literal("rpc.discover"),
    id: jsonRpcIdSchema.optional(),
    params: z.record(z.string(), z.unknown()).optional(),
  })
  .merge(rpcEnvelopeExtensionsSchema)
  .passthrough()
  .superRefine((value, ctx) => {
    if (value.params === undefined) {
      return;
    }
    let encoded: string;
    try {
      encoded = JSON.stringify(value.params);
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["params"],
        message: "`params` must be JSON-serializable",
      });
      return;
    }
    if (utf8ByteLength(encoded) > AGENT_RPC_DISCOVER_PARAMS_JSON_MAX_BYTES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["params"],
        message: `rpc.discover params exceed max UTF-8 size (${AGENT_RPC_DISCOVER_PARAMS_JSON_MAX_BYTES} bytes)`,
      });
    }
  });

const clientTokenCarrierParamsSchema = tokenCarrierSchema.strict();
const agentGetProfileParamsSchema = tokenCarrierSchema
  .extend({
    include_diagnostics: z.boolean().optional(),
  })
  .strict();
const agentActionCorrelationSchema = z.object({
  trace_id: nonEmptyStringSchema.optional(),
  requested_by: nonEmptyStringSchema.optional(),
});
const agentActionTokenCarrierSchema = tokenCarrierSchema.merge(agentActionCorrelationSchema);
const agentActionRunParamsSchema = agentActionTokenCarrierSchema
  .extend({
    action_id: nonEmptyStringSchema,
    idempotency_key: nonEmptyStringSchema,
    trigger_id: nonEmptyStringSchema.optional(),
    expected_definition_hash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    io: actionIoConfigurationSchema.optional(),
  })
  .strict();
const agentActionValidateRunParamsSchema = agentActionTokenCarrierSchema
  .extend({
    action_id: nonEmptyStringSchema,
    idempotency_key: nonEmptyStringSchema,
    trigger_id: nonEmptyStringSchema.optional(),
    expected_definition_hash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    io: actionIoConfigurationSchema.optional(),
  })
  .strict();
const agentActionCancelParamsSchema = agentActionTokenCarrierSchema
  .extend({
    execution_id: nonEmptyStringSchema,
  })
  .strict();
const agentActionGetExecutionParamsSchema = agentActionTokenCarrierSchema
  .extend({
    execution_id: nonEmptyStringSchema,
    include_output: z.boolean().optional(),
    stdout_offset: z.number().int().min(0).optional(),
    stdout_cursor: z.number().int().min(0).optional(),
    output_offset: z.number().int().min(0).optional(),
    stderr_offset: z.number().int().min(0).optional(),
    stderr_cursor: z.number().int().min(0).optional(),
    max_output_bytes: z
      .number()
      .int()
      .min(1)
      .max(AGENT_ACTION_GET_EXECUTION_MAX_OUTPUT_BYTES)
      .optional(),
  })
  .strict();

type ClientTokenCarrierParams = z.infer<typeof clientTokenCarrierParamsSchema>;

const refineClientTokenCarrierParamsSize = (
  value: { params?: ClientTokenCarrierParams | undefined },
  ctx: z.RefinementCtx,
  methodLabel: string,
): void => {
  if (value.params === undefined) {
    return;
  }
  let encoded: string;
  try {
    encoded = JSON.stringify(value.params);
  } catch {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["params"],
      message: "`params` must be JSON-serializable",
    });
    return;
  }
  if (utf8ByteLength(encoded) > AGENT_CLIENT_TOKEN_CARRIER_PARAMS_JSON_MAX_BYTES) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["params"],
      message: `${methodLabel} params exceed max UTF-8 size (${AGENT_CLIENT_TOKEN_CARRIER_PARAMS_JSON_MAX_BYTES} bytes)`,
    });
  }
};

const agentGetHealthCommandSchema = z
  .object({
    jsonrpc: z.literal("2.0").default("2.0"),
    method: z.literal("agent.getHealth"),
    id: jsonRpcIdSchema.optional(),
    params: clientTokenCarrierParamsSchema.optional(),
  })
  .merge(rpcEnvelopeExtensionsSchema)
  .passthrough()
  .superRefine((value, ctx) => {
    refineClientTokenCarrierParamsSize(value, ctx, "agent.getHealth");
  });

const agentGetProfileCommandSchema = z
  .object({
    jsonrpc: z.literal("2.0").default("2.0"),
    method: z.literal("agent.getProfile"),
    id: jsonRpcIdSchema.optional(),
    params: agentGetProfileParamsSchema.optional(),
  })
  .merge(rpcEnvelopeExtensionsSchema)
  .passthrough()
  .superRefine((value, ctx) => {
    refineClientTokenCarrierParamsSize(value, ctx, "agent.getProfile");
  });

const clientTokenGetPolicyCommandSchema = z
  .object({
    jsonrpc: z.literal("2.0").default("2.0"),
    method: z.literal("client_token.getPolicy"),
    id: jsonRpcIdSchema.optional(),
    params: clientTokenCarrierParamsSchema.optional(),
  })
  .merge(rpcEnvelopeExtensionsSchema)
  .passthrough()
  .superRefine((value, ctx) => {
    refineClientTokenCarrierParamsSize(value, ctx, "client_token.getPolicy");
  });

const agentActionRunCommandSchema = z
  .object({
    jsonrpc: z.literal("2.0").default("2.0"),
    method: z.literal("agent.action.run"),
    id: jsonRpcIdSchema.optional(),
    params: agentActionRunParamsSchema,
  })
  .merge(rpcEnvelopeExtensionsSchema)
  .passthrough();

const agentActionValidateRunCommandSchema = z
  .object({
    jsonrpc: z.literal("2.0").default("2.0"),
    method: z.literal("agent.action.validateRun"),
    id: jsonRpcIdSchema.optional(),
    params: agentActionValidateRunParamsSchema,
  })
  .merge(rpcEnvelopeExtensionsSchema)
  .passthrough();

const agentActionCancelCommandSchema = z
  .object({
    jsonrpc: z.literal("2.0").default("2.0"),
    method: z.literal("agent.action.cancel"),
    id: jsonRpcIdSchema.optional(),
    params: agentActionCancelParamsSchema,
  })
  .merge(rpcEnvelopeExtensionsSchema)
  .passthrough();

const agentActionGetExecutionCommandSchema = z
  .object({
    jsonrpc: z.literal("2.0").default("2.0"),
    method: z.literal("agent.action.getExecution"),
    id: jsonRpcIdSchema.optional(),
    params: agentActionGetExecutionParamsSchema,
  })
  .merge(rpcEnvelopeExtensionsSchema)
  .passthrough();

const operationEnvelope = z
  .object({
    jsonrpc: z.literal("2.0").default("2.0"),
    id: z.union([nonEmptyStringSchema, z.number().finite()]).optional(),
  })
  .merge(rpcEnvelopeExtensionsSchema)
  .passthrough();
const describeQueryCommandSchema = operationEnvelope.extend({
  method: z.literal("sql.describeQuery"),
  id: z.union([z.string().regex(/\S/), z.number().finite()]),
  params: sqlDescribeQueryParamsSchema,
});
const sourceSchemaCommandSchema = operationEnvelope.extend({
  method: z.literal("sql.describeSchema"),
  params: sourceSchemaParamsSchema,
});
const sourceDiscoveryCommandSchema = operationEnvelope.extend({
  method: z.literal("sql.describeSource"),
  params: sourceDiscoveryParamsSchema,
});
const sqlOperationExecuteCommandSchema = operationEnvelope.extend({
  method: z.literal("sql.operation.execute"),
  params: sqlOperationExecuteParamsSchema,
});
const sqlOperationGetCommandSchema = operationEnvelope.extend({
  method: z.literal("sql.operation.get"),
  params: sqlOperationReferenceParamsSchema,
});
const sqlOperationCancelCommandSchema = operationEnvelope.extend({
  method: z.literal("sql.operation.cancel"),
  params: sqlOperationReferenceParamsSchema,
});

const actionIoEnvelope = operationEnvelope.extend({
  id: z.union([nonEmptyStringSchema, z.number().finite()]),
});
const actionIoSendInputCommandSchema = actionIoEnvelope.extend({
  method: z.literal("agent.action.sendInput"),
  params: actionIoSendInputParamsSchema,
});
const actionIoCloseInputCommandSchema = actionIoEnvelope.extend({
  method: z.literal("agent.action.closeInput"),
  params: actionIoCloseInputParamsSchema,
});
const actionIoGetInputStatusCommandSchema = actionIoEnvelope.extend({
  method: z.literal("agent.action.getInputStatus"),
  params: actionIoGetInputStatusParamsSchema,
});
const actionIoReadCommandSchema = actionIoEnvelope.extend({
  method: z.literal("agent.action.readIo"),
  params: actionIoReadParamsSchema,
});
const actionCatalogCommandSchema = actionIoEnvelope.extend({
  method: z.literal("agent.action.listAvailable"),
  params: actionCatalogParamsSchema,
});
const actionIoFindExecutionCommandSchema = actionIoEnvelope.extend({
  method: z.literal("agent.action.findExecution"),
  params: actionIoFindExecutionParamsSchema,
});
export const supportedAgentRpcMethods = [
  "agent.getHealth",
  "agent.getProfile",
  "agent.action.run",
  "agent.action.validateRun",
  "agent.action.cancel",
  "agent.action.getExecution",
  "agent.action.sendInput",
  "agent.action.closeInput",
  "agent.action.getInputStatus",
  "agent.action.readIo",
  "agent.action.listAvailable",
  "agent.action.findExecution",
  "client_token.getPolicy",
  "rpc.discover",
  "sql.describeQuery",
  "sql.describeSchema",
  "sql.describeSource",
  "sql.bulkInsert",
  "sql.cancel",
  "sql.execute",
  "sql.executeBatch",
  "sql.operation.execute",
  "sql.operation.get",
  "sql.operation.cancel",
] as const;

const rpcCommand = z.discriminatedUnion("method", [
  agentGetHealthCommandSchema,
  agentGetProfileCommandSchema,
  agentActionRunCommandSchema,
  agentActionValidateRunCommandSchema,
  agentActionCancelCommandSchema,
  agentActionGetExecutionCommandSchema,
  actionIoSendInputCommandSchema,
  actionIoCloseInputCommandSchema,
  actionIoGetInputStatusCommandSchema,
  actionIoReadCommandSchema,
  actionCatalogCommandSchema,
  actionIoFindExecutionCommandSchema,
  clientTokenGetPolicyCommandSchema,
  describeQueryCommandSchema,
  sourceSchemaCommandSchema,
  sourceDiscoveryCommandSchema,
  sqlOperationExecuteCommandSchema,
  sqlOperationGetCommandSchema,
  sqlOperationCancelCommandSchema,
  sqlExecuteCommandSchema,
  sqlExecuteBatchCommandSchema,
  sqlBulkInsertCommandSchema,
  sqlCancelCommandSchema,
  rpcDiscoverCommandSchema,
]);

export const isGuardedQuery = (item: z.infer<typeof rpcCommand>): boolean =>
  item.method === "sql.describeQuery" ||
  (item.method === "sql.execute" && item.params.options?.read_only === true);

export const requiresSingleResponse = (item: z.infer<typeof rpcCommand>): boolean =>
  isGuardedQuery(item) ||
  ((item.method === "sql.bulkInsert" || item.method === "sql.executeBatch") &&
    "protectedOperation" in item.params) ||
  ((item.method === "agent.action.run" || item.method === "agent.action.validateRun") &&
    item.params.expected_definition_hash !== undefined);

export const bridgeSingleCommandSchema = rpcCommand.superRefine((item, ctx) => {
  if (item.method.startsWith("sql.") && ("read_only" in item || "readOnly" in item)) {
    ctx.addIssue({ code: "custom", path: ["read_only"], message: "Use params.options.read_only" });
  }
  if (
    (item.method === "agent.action.run" || item.method === "agent.action.validateRun") &&
    item.params.expected_definition_hash !== undefined &&
    item.params.io !== undefined
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["params", "io"],
      message: "Definition guard v1 does not authorize interactive I/O",
    });
  }
  if (
    requiresSingleResponse(item) &&
    (item.id == null || (typeof item.id === "string" && !item.id.trim()))
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["id"],
      message: "Protected requests require an explicit identifier",
    });
  }
});

const bridgeBatchCommandSchema = legacyArray(bridgeSingleCommandSchema)
  .min(1, { message: "Batch must include at least one command" })
  .max(AGENT_MAX_BATCH_SIZE_LIMIT, {
    message: `Batch cannot exceed ${AGENT_MAX_BATCH_SIZE_LIMIT} commands`,
  })
  .superRefine((items, ctx) => {
    const seenIds = new Set<string>();
    items.forEach((item, index) => {
      if (requiresSingleResponse(item))
        ctx.addIssue({
          code: "custom",
          path: [index],
          message: "Protected requests must be sent individually",
        });
      const id = item.id;
      if (id === undefined || id === null) {
        return;
      }

      const normalizedId = `${typeof id}:${String(id)}`;
      if (seenIds.has(normalizedId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, "id"],
          message: "Batch ids must be unique",
        });
        return;
      }

      seenIds.add(normalizedId);
    });
  });

export const bridgeCommandSchema = z.union([bridgeSingleCommandSchema, bridgeBatchCommandSchema]);

export type BridgeSingleCommand = z.infer<typeof bridgeSingleCommandSchema>;
export type BridgeBatchCommand = z.infer<typeof bridgeBatchCommandSchema>;
export type BridgeCommand = z.infer<typeof bridgeCommandSchema>;

export const agentCommandPaginationSchema = z
  .object({
    page: z.coerce.number().int().positive().optional(),
    pageSize: z.coerce.number().int().positive().max(AGENT_PAGE_SIZE_LIMIT).optional(),
    cursor: nonEmptyStringSchema.optional(),
  })
  .superRefine((value, ctx) => {
    const hasPage = value.page !== undefined || value.pageSize !== undefined;
    const hasBothPageAndSize = value.page !== undefined && value.pageSize !== undefined;
    const hasCursor = value.cursor !== undefined;

    if (hasPage && !hasBothPageAndSize) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["page"],
        message: "`page` and `pageSize` must be sent together",
      });
    }

    if (hasCursor && hasPage) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["cursor"],
        message: "`cursor` cannot be combined with `page`/`pageSize`",
      });
    }

    if (!hasCursor && !hasBothPageAndSize) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["page"],
        message: "Provide either `cursor` or (`page` and `pageSize`)",
      });
    }
  });

export type AgentCommandPagination = z.infer<typeof agentCommandPaginationSchema>;

/** Gzip policy for hub-originated PayloadFrames to the agent (REST, agents:command). */
export const payloadFrameCompressionSchema = z.enum(["default", "none", "always"]);
export type PayloadFrameCompression = z.infer<typeof payloadFrameCompressionSchema>;

export const agentCommandBodySchema = z
  .object({
    read_only: z.never().optional(),
    readOnly: z.never().optional(),
    agentId: nonEmptyStringSchema,
    command: bridgeCommandSchema,
    /** Bridge wait (HTTP/Socket): aligned with `computeBridgeWaitTimeoutMs` ceiling (`AGENT_TIMEOUT_MS_LIMIT` + 60s headroom). */
    timeoutMs: z.coerce.number().int().positive().max(360_000).optional(),
    pagination: agentCommandPaginationSchema.optional(),
    /**
     * Optional gzip policy for `rpc:request` PayloadFrames emitted to the agent.
     * Omitted or `default`: threshold 4096, **auto** — gzip only if strictly smaller than raw JSON (plug_agente OutboundCompressionMode.auto).
     * `none`: never gzip. `always`: threshold 1, **always_gzip** — gzip even if larger,
     * unless the frame would exceed the negotiated inflation-ratio guard.
     */
    payloadFrameCompression: payloadFrameCompressionSchema.optional(),
    /**
     * Opt-in for `meta.serverTimings` on `agents:command_response`. When `true`,
     * the hub attaches the per-phase latency snapshot collected for this
     * request to the response envelope. See `docs/api_rest_bridge.md`
     * ("Server-side phase diagnostics"). Costs roughly ~120 bytes per response,
     * so the flag is opt-in to avoid inflating high-throughput consumers that
     * do not consume timings.
     */
    requestServerTimings: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.pagination) {
      return;
    }

    if (Array.isArray(value.command)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["pagination"],
        message: "`pagination` is supported only for single `sql.execute` commands",
      });
      return;
    }

    if (value.command.method !== "sql.execute") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["pagination"],
        message: "`pagination` is supported only for `sql.execute`",
      });
      return;
    }

    if (value.command.params.options?.multi_result === true) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["pagination"],
        message: "`pagination` cannot be combined with `options.multi_result=true`",
      });
    }

    const isPreserve =
      value.command.params.options?.execution_mode === "preserve" ||
      value.command.params.options?.preserve_sql === true;
    if (isPreserve) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["pagination"],
        message:
          "`pagination` cannot be combined with `options.execution_mode=preserve` or `options.preserve_sql=true`",
      });
    }
  });

export type AgentCommandBody = z.infer<typeof agentCommandBodySchema>;
