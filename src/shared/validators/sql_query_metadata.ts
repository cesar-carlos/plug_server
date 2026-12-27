import { z } from "zod";
import { isRecord } from "../utils/rpc_types";

const nonNegative = z.number().int().nonnegative();
const maxColumns = 1024;

/** Legacy execute can return a name alone. Unknown attributes must not be inferred. */
export const sqlColumnMetadataSchema = z.strictObject({
  name: z.string().min(1).max(256).regex(/\S/),
  ordinal: z.number().int().min(1).max(maxColumns).optional(),
  odbc_type: z.number().int().optional(),
  type_system: z.enum(["odbc_fast", "odbc"]).optional(),
  native_type: z.string().min(1).max(256).regex(/\S/).optional(),
  nullable: z.boolean().optional(),
  size: nonNegative.optional(),
  precision: nonNegative.optional(),
  scale: nonNegative.optional(),
});

const describedColumn = sqlColumnMetadataSchema.required({ ordinal: true });
export const sqlDescribeQueryResultSchema = z.strictObject({
  contractVersion: z.literal(1),
  column_metadata: z
    .array(describedColumn)
    .min(1)
    .max(maxColumns)
    .refine(
      (columns) =>
        columns.every(
          (c, i) =>
            c.ordinal === i + 1 && (c.odbc_type === undefined) === (c.type_system === undefined),
        ),
      "Expected contiguous ordinals and paired ODBC type and type system",
    ),
});

const responseFields = new Set(["jsonrpc", "id", "result", "error", "api_version", "meta"]);

/** Validate before either stream registration or forwarding the original frame. */
export const isGuardedQueryResponse = (method: string | undefined, body: unknown): boolean => {
  if (
    !isRecord(body) ||
    Array.isArray(body) ||
    body.jsonrpc !== "2.0" ||
    (!(typeof body.id === "string" && body.id.trim()) && !Number.isFinite(body.id)) ||
    Object.keys(body).some((key) => !responseFields.has(key))
  )
    return false;
  if ("error" in body)
    return (
      !("result" in body) &&
      isRecord(body.error) &&
      Number.isInteger(body.error.code) &&
      typeof body.error.message === "string"
    );
  if (method === "sql.describeQuery")
    return sqlDescribeQueryResultSchema.safeParse(body.result).success;
  const result = body.result;
  return (
    method === "sql.execute" &&
    isRecord(result) &&
    Array.isArray(result.rows) &&
    result.row_count === result.rows.length &&
    typeof result.truncated === "boolean" &&
    result.affected_rows == null &&
    !("stream_id" in result) &&
    !("result_sets" in result) &&
    !("items" in result) &&
    !result.multi_result
  );
};
