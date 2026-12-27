import { describe, expect, it } from "vitest";

import {
  appendSqlStreamChunkRows,
  countSqlExecuteResultRowsInEnvelope,
  countSqlStreamChunkRows,
  mergeSqlStreamRpcResponse,
  mergeSqlStreamRpcResponseWithAppendedRows,
  mergeSqlStreamRpcResponseWithOwnedRows,
} from "../../../../src/application/agent_commands/merge_sql_stream_rpc_response";

describe("merge_sql_stream_rpc_response counters", () => {
  it("replaces the initial zero row_count with the materialized count without changing metadata", () => {
    const initial = {
      result: {
        stream_id: "s",
        rows: [],
        row_count: 0,
        returned_rows: 2,
        affected_rows: null,
        truncated: true,
        effective_max_rows: 2,
        max_rows_handling: "response_truncation",
      },
    };
    const rows = [{ id: 1 }, { id: 2 }];
    const complete = { total_rows: 2 };
    const { stream_id: _stream, ...metadata } = initial.result;
    const expected = { result: { ...metadata, rows, row_count: 2, total_rows: 2 } };
    expect(mergeSqlStreamRpcResponse(initial, [{ rows }], complete)).toEqual(expected);
    expect(mergeSqlStreamRpcResponseWithAppendedRows(initial, rows, complete)).toEqual(expected);
    expect(mergeSqlStreamRpcResponseWithOwnedRows(initial, rows, complete)).toEqual(expected);
    expect(initial.result.row_count).toBe(0);
  });

  it("keeps absent and nullable counts distinct from a numeric stream counter", () => {
    const rows = [{ id: 1 }];
    for (const metadata of [{}, { row_count: null, returned_rows: null }]) {
      expect(
        mergeSqlStreamRpcResponse({ result: metadata }, [{ rows }], { total_rows: 1 }),
      ).toStrictEqual({ result: { ...metadata, rows, total_rows: 1 } });
    }
  });

  it("preserves legacy unindexed rows but rejects mixing them with indexed chunks", () => {
    const initial = { result: { rows: [] } };
    const chunk = { rows: [{ n: 1 }] };
    expect(mergeSqlStreamRpcResponse(initial, [chunk], {})).toEqual({
      result: { rows: chunk.rows, total_rows: 1 },
    });
    expect(() =>
      mergeSqlStreamRpcResponse(initial, [chunk, { ...chunk, chunk_index: 1 }], { total_rows: 2 }),
    ).toThrow("sequence");
  });
  it.each([1, 3, -1, 2.5, "2", null])(
    "rejects total_rows=%j when the initial and appended rows add up to two",
    (total_rows) => {
      const initial = { result: { rows: [{ id: 0 }], stream_id: "s" } };
      const rows = [{ id: 1 }];
      const end = { total_rows };
      expect(() => mergeSqlStreamRpcResponse(initial, [{ rows }], end)).toThrow("total_rows");
      expect(() => mergeSqlStreamRpcResponseWithOwnedRows(initial, rows, end)).toThrow(
        "total_rows",
      );
      expect(() => mergeSqlStreamRpcResponseWithAppendedRows(initial, rows, end)).toThrow(
        "total_rows",
      );
    },
  );

  it("rejects an empty stream claiming a positive row count", () => {
    expect(() => mergeSqlStreamRpcResponse({ result: {} }, [], { total_rows: 1 })).toThrow(
      "total_rows",
    );
    expect(mergeSqlStreamRpcResponse({ result: {} }, [], { total_rows: 0 })).toEqual({
      result: { rows: [], total_rows: 0 },
    });
  });

  it("transfers an owned accumulator without changing the envelope or nullable metadata", () => {
    const initial = {
      jsonrpc: "2.0",
      id: "r",
      result: { rows: [], stream_id: "s", affected_rows: null, metadata: { nullable: null } },
    };
    const rows = [{ id: 1 }, { id: 2 }];
    const complete = { total_rows: 2 };
    const merged = mergeSqlStreamRpcResponseWithOwnedRows(initial, rows, complete) as {
      result: { rows: unknown[] };
    };
    expect(merged).toEqual(mergeSqlStreamRpcResponseWithAppendedRows(initial, rows, complete));
    expect(merged.result.rows).toBe(rows);
    expect(initial.result.rows).toEqual([]);
    expect(initial.result.stream_id).toBe("s");
    const copied = mergeSqlStreamRpcResponseWithAppendedRows(initial, rows, complete) as {
      result: { rows: unknown[] };
    };
    expect(copied.result.rows).not.toBe(rows);
  });

  it("preserves initial row order and copies when prepending initial rows", () => {
    const initial = { result: { rows: [{ id: 0 }], stream_id: "s" } };
    const rows = [{ id: 1 }];
    const merged = mergeSqlStreamRpcResponseWithOwnedRows(initial, rows, {}) as {
      result: { rows: unknown[]; total_rows: number };
    };
    expect(merged.result.rows).toEqual([{ id: 0 }, { id: 1 }]);
    expect(merged.result.total_rows).toBe(2);
    expect(rows).toEqual([{ id: 1 }]);
    expect(initial.result.rows).toEqual([{ id: 0 }]);
  });

  it.each(["error", "aborted"])(
    "never publishes owned partial rows on terminal %s",
    (terminal_status) => {
      const rows = [{ id: 1 }];
      expect(() =>
        mergeSqlStreamRpcResponseWithOwnedRows({ result: { rows: [] } }, rows, { terminal_status }),
      ).toThrow("terminal_status");
      expect(rows).toEqual([{ id: 1 }]);
    },
  );
  it("countSqlExecuteResultRowsInEnvelope reads result.rows length", () => {
    expect(
      countSqlExecuteResultRowsInEnvelope({
        jsonrpc: "2.0",
        id: "1",
        result: { rows: [1, 2, 3], stream_id: "s" },
      }),
    ).toBe(3);
    expect(countSqlExecuteResultRowsInEnvelope({})).toBe(0);
    expect(countSqlExecuteResultRowsInEnvelope(null)).toBe(0);
  });

  it("countSqlStreamChunkRows reads chunk.rows length", () => {
    expect(countSqlStreamChunkRows({ rows: ["a", "b"] })).toBe(2);
    expect(countSqlStreamChunkRows({})).toBe(0);
  });

  it("appendSqlStreamChunkRows appends rows and returns count", () => {
    const target: unknown[] = [0];
    expect(appendSqlStreamChunkRows(target, { rows: ["a", "b"] })).toBe(2);
    expect(target).toEqual([0, "a", "b"]);
    expect(appendSqlStreamChunkRows(target, {})).toBe(0);
  });

  it("mergeSqlStreamRpcResponseWithAppendedRows merges initial and streamed rows", () => {
    const merged = mergeSqlStreamRpcResponseWithAppendedRows(
      {
        jsonrpc: "2.0",
        id: "1",
        result: {
          rows: [{ id: 1 }],
          stream_id: "stream-1",
        },
      },
      [{ id: 2 }, { id: 3 }],
      { total_rows: 3 },
    ) as { result: { rows: unknown[]; total_rows: number; stream_id?: string } };

    expect(merged.result.rows).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(merged.result.total_rows).toBe(3);
    expect("stream_id" in merged.result).toBe(false);
  });
});
