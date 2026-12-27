import { it, expect } from "vitest";
import {
  isGuardedQueryResponse,
  sqlColumnMetadataSchema,
} from "../../../../src/shared/validators/sql_query_metadata";
const isQueryDescriptionResponse = (data: unknown): boolean =>
  isGuardedQueryResponse("sql.describeQuery", data);

it("requires a complete read-only envelope even for empty rows", () => {
  const rpc = { jsonrpc: "2.0", id: 0 };
  const result = { rows: [], row_count: 0, truncated: false };
  expect(isGuardedQueryResponse("sql.execute", { ...rpc, result })).toBe(true);
  for (const extra of [
    { truncated: undefined },
    { row_count: 1 },
    { affected_rows: 0 },
    { stream_id: "s" },
    { result_sets: [] },
    { multi_result: true },
  ]) {
    expect(isGuardedQueryResponse("sql.execute", { ...rpc, result: { ...result, ...extra } })).toBe(
      false,
    );
  }
});

it("keeps name-only columns readable and validates the richer description without coercion", () => {
  expect(sqlColumnMetadataSchema.parse({ name: "old" })).toEqual({ name: "old" });
  const valid = {
    name: "amount",
    ordinal: 1,
    native_type: "decimal",
    odbc_type: 3,
    type_system: "odbc",
    nullable: false,
    precision: 9,
    scale: 0,
    size: 4,
  };
  const rpc = { jsonrpc: "2.0", id: 0 };
  const result = { contractVersion: 1, column_metadata: [valid] };
  const error = { code: -32000, message: "Declined", data: { retryable: false } };
  expect(isQueryDescriptionResponse({ ...rpc, result })).toBe(true);
  expect(isQueryDescriptionResponse({ ...rpc, error })).toBe(true);
  expect(isQueryDescriptionResponse({ ...rpc, result, error })).toBe(false);
  for (const column_metadata of [
    [],
    [valid, valid],
    [{ name: "x" }],
    [{ name: "x", ordinal: 1, odbc_type: 4 }],
    [{ ...valid, values: [] }],
    [{ ...valid, scale: -1 }],
    [{ ...valid, name: " " }],
    [{ ...valid, nullable: 0 }],
    Array.from({ length: 1025 }, (_, i) => ({ name: "c", ordinal: i + 1 })),
  ]) {
    expect(isQueryDescriptionResponse({ ...rpc, result: { ...result, column_metadata } })).toBe(
      false,
    );
  }
  for (const extra of [{ rows: [] }, { stream_id: "stream" }, { contractVersion: 2 }]) {
    expect(isQueryDescriptionResponse({ ...rpc, result: { ...result, ...extra } })).toBe(false);
  }
});
