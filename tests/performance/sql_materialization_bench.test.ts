import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { expect, it } from "vitest";
import { inspectSqlStreamChunk } from "../../src/infrastructure/codecs/sql_stream_chunk_inspection";
import { normalizeColumnarSqlChunk } from "../../src/infrastructure/codecs/sql_stream_chunk_codec";
import * as mergeModule from "../../src/application/agent_commands/merge_sql_stream_rpc_response";
import { startRestStreamMaterialization } from "../../src/presentation/socket/hub/relay/rest_stream_materialize_handler";
import {
  getActiveStreamRouteByRequestId,
  removeActiveStreamRoute,
} from "../../src/presentation/socket/hub/registries/active_stream_registry";

interface Sample {
  ms: number;
  cpu: NodeJS.CpuUsage;
  heapGrowthBytes: number;
}

const measureRuns = (run: () => unknown): Sample[] => {
  const samples = [];
  for (let sample = -2; sample < 9; sample++) {
    global.gc?.();
    const heap = process.memoryUsage().heapUsed;
    const cpu = process.cpuUsage();
    const start = performance.now();
    for (let iteration = 0; iteration < 12; iteration++) run();
    if (sample >= 0)
      samples.push({
        ms: (performance.now() - start) / 12,
        cpu: process.cpuUsage(cpu),
        heapGrowthBytes: process.memoryUsage().heapUsed - heap,
      });
  }
  return samples;
};

// Include admission, credits and settlement, without timing frame encoding or I/O.
const measureIndexedStream = (): {
  name: string;
  rowCount: number;
  width: number;
  samples: Sample[];
  outputHash: string;
} => {
  const id = "synthetic-rest";
  const chunks = Array.from({ length: 1012 }, (_, chunk_index) => ({
    chunk_index,
    rows: [{ n: chunk_index }],
    total_chunks: 1012,
  }));
  const metadata = { originalSizeBytes: 128 };
  const run = (): unknown => {
    let output: unknown;
    startRestStreamMaterialization({
      socketId: id,
      streamId: id,
      decoded: { data: { result: { stream_id: id, rows: [] } }, frame: { originalSize: 64 } },
      pendingRequest: {
        agentId: id,
        primaryRequestId: id,
        correlationIds: [id],
        socketId: id,
        createdAtMs: Date.now(),
        acked: true,
        timeoutHandle: setTimeout(() => undefined, 60000),
        resolve: (value) => {
          output = value;
        },
        reject: (error) => {
          throw error;
        },
      },
      emitRpcStreamPullForRoute: () => undefined,
    });
    const route = getActiveStreamRouteByRequestId(id)!;
    try {
      for (const chunk of chunks) route.onChunk(chunk, metadata);
      route.onComplete({ total_rows: chunks.length });
      return output;
    } finally {
      removeActiveStreamRoute(route);
    }
  };
  // Warm the full handler before timing small frames.
  for (let i = 0; i < 100; i++) run();
  const result = run();
  expect(result).toEqual({
    result: { total_rows: chunks.length, rows: chunks.flatMap((chunk) => chunk.rows) },
  });
  return {
    name: "rest-indexed-stream",
    rowCount: chunks.length,
    width: 1,
    samples: measureRuns(run),
    outputHash: createHash("sha256").update(JSON.stringify(result)).digest("hex"),
  };
};

// Synthetic protocol work only: no database, native agent or shared fixture.
it("measures exact columnar normalization and REST completion", () => {
  const phase = process.env.HUB_MATERIALIZATION_BENCH_PHASE ?? "after";
  if (!["before", "after"].includes(phase)) throw new Error("Invalid benchmark phase");
  const reports = [];
  for (const [name, rowCount, width, textual] of [
    ["numeric", 2000, 16, false],
    ["wide", 1000, 64, false],
    ["unicode", 2000, 16, true],
  ] as const) {
    const chunk = {
      stream_id: "synthetic",
      request_id: "r",
      chunk_index: 0,
      rows: [],
      columnar: {
        row_count: rowCount,
        columns: Array.from({ length: width }, (_, column) => ({
          name: `c${column}`,
          type: "object",
          values: Array.from({ length: rowCount }, (_, row) =>
            row % 7 === 0 ? null : textual ? `ação 🎉 ${row}` : row + column / 10,
          ),
        })),
      },
    };
    const run = (): ReturnType<typeof normalizeColumnarSqlChunk> => {
      const inspection = inspectSqlStreamChunk(chunk);
      if (!inspection.ok) throw new Error(inspection.message);
      return normalizeColumnarSqlChunk(
        chunk,
        { maxRows: 50000, maxBytes: 10000000 },
        undefined,
        inspection,
      );
    };
    const expected = run()!;
    expect(expected.originalSizeBytes).toBe(Buffer.byteLength(JSON.stringify(expected.payload)));
    reports.push({
      name,
      rowCount,
      width,
      samples: measureRuns(run),
      outputHash: createHash("sha256").update(JSON.stringify(expected.payload)).digest("hex"),
    });
  }
  const merge =
    (
      mergeModule as typeof mergeModule & {
        mergeSqlStreamRpcResponseWithOwnedRows?: typeof mergeModule.mergeSqlStreamRpcResponseWithAppendedRows;
      }
    ).mergeSqlStreamRpcResponseWithOwnedRows ??
    mergeModule.mergeSqlStreamRpcResponseWithAppendedRows;
  const source = Array.from({ length: 100000 }, (_, id) => ({ id }));
  const initial = {
    jsonrpc: "2.0",
    id: "r",
    result: { rows: [], stream_id: "s", affected_rows: null },
  };
  const complete = { total_rows: source.length };
  const samples = [];
  for (let sample = -2; sample < 9; sample++) {
    const accumulators = Array.from({ length: 12 }, () => source.slice());
    global.gc?.();
    const heap = process.memoryUsage().heapUsed;
    const cpu = process.cpuUsage();
    const start = performance.now();
    for (const accumulator of accumulators) merge(initial, accumulator, complete);
    if (sample >= 0)
      samples.push({
        ms: (performance.now() - start) / 12,
        cpu: process.cpuUsage(cpu),
        heapGrowthBytes: process.memoryUsage().heapUsed - heap,
      });
  }
  const merged = merge(initial, source.slice(), complete);
  expect(merged).toEqual(
    mergeModule.mergeSqlStreamRpcResponseWithAppendedRows(initial, source, complete),
  );
  reports.push({
    name: "rest-completion",
    rowCount: source.length,
    width: 1,
    samples,
    outputHash: createHash("sha256").update(JSON.stringify(merged)).digest("hex"),
  });
  reports.push(measureIndexedStream());
  const files = [
    "src/presentation/socket/hub/relay/rest_stream_materialize_handler.ts",
    "src/infrastructure/codecs/sql_stream_chunk_inspection.ts",
    "src/infrastructure/codecs/sql_stream_chunk_codec.ts",
    "src/application/agent_commands/merge_sql_stream_rpc_response.ts",
  ];
  mkdirSync("tmp", { recursive: true });
  writeFileSync(
    `tmp/sql-materialization-${phase}.json`,
    JSON.stringify(
      {
        node: process.version,
        platform: process.platform,
        phase,
        repetitions: 9,
        iterations: 12,
        files: files.map((path) => ({
          path,
          sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
        })),
        reports,
      },
      null,
      2,
    ),
  );
});
