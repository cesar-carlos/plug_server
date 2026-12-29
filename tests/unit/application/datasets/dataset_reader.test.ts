import { it, expect, vi } from "vitest";
import {
  DatasetReader,
  type DatasetBridge,
} from "../../../../src/application/datasets/dataset_reader";
import { DatasetCursors } from "../../../../src/application/datasets/dataset_cursors";
import { readCommand } from "../../../../src/application/datasets/dataset_templates";
import type { ReadGrant } from "../../../../src/domain/ports/dataset.port";
import { AgentResponseInterruptedError } from "../../../../src/shared/errors/agent_disconnected_before_dispatch.error";
import { parseDatasetTokens } from "../../../../src/shared/config/dataset_tokens";
const grant: ReadGrant = {
  datasetId: "vendas",
  template: "vendas-v1",
  agentId: "a",
  clientId: "c",
  ownerId: "o",
  agentName: "fixture",
  generation: "1",
  company: 1,
  branch: 3,
  published: true,
  channel: "mcp",
  identityHash: "a".repeat(64),
  database: "fixture",
  dialect: "sybase",
};
const request = {
  agentId: "a",
  parameters: { CodEmpresa: 1, DataInicial: "2026-01-01", DataFinal: "2026-01-02" },
  pagination: { pageSize: 1 },
};
const session = { hash: "hash", grants: [grant] };

it.each([
  { template: "vendas-v1", pageSize: 1000 },
  { template: "vendas-v1", pageSize: 37 },
  { template: "estoque-v1", pageSize: 1 },
] as const)(
  "uses pageSize=$pageSize as max_rows for $template on the first page and continuation",
  ({ template, pageSize }) => {
    const source = { ...grant, template };
    const input = { ...request, pagination: { pageSize } };
    const first = readCommand(source, input, "fixture", "first");
    const next = readCommand(source, input, "fixture", "next", "agent-cursor");
    if (first.method !== "sql.execute" || next.method !== "sql.execute") {
      throw new Error("Expected single SQL reads");
    }
    expect([first.params.options, next.params.options]).toStrictEqual([
      { read_only: true, max_rows: pageSize, page: 1, page_size: pageSize },
      { read_only: true, max_rows: pageSize, cursor: "agent-cursor" },
    ]);
  },
);

it("does not replay an interrupted read or expose details", async () => {
  const dispatch = vi
    .fn<DatasetBridge["dispatch"]>()
    .mockRejectedValue(new AgentResponseInterruptedError());
  const reader = new DatasetReader(
    { resolve: async () => [grant] },
    { dispatch, token: () => "fixture", check: vi.fn() },
  );
  await expect(
    reader.execute(session, "vendas", request, new AbortController().signal, "ref"),
  ).rejects.toMatchObject({
    statusCode: 503,
    details: { commandDispatched: true, retryable: false, outcomeUnknown: true },
  });
  expect(dispatch).toHaveBeenCalledTimes(1);
});
it("returns validated sales rows without serializing the entire page in the reader", async () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({
    id: i + 1,
    empresa: 1,
    filial: 3,
    data_venda: "2026-01-01",
    valor_total: "-9999999999999999.99",
  }));
  const reader = new DatasetReader(
    { resolve: async () => [grant] },
    {
      check: vi.fn(),
      token: () => "fixture",
      dispatch: async ({ command, authorizeDataset }) => {
        await authorizeDataset();
        return {
          requestId: "ref",
          response: {
            jsonrpc: "2.0",
            id: command.id,
            result: {
              rows,
              row_count: rows.length,
              truncated: false,
              pagination: {
                page: 1,
                page_size: 1000,
                returned_rows: 1000,
                has_next_page: false,
                has_previous_page: false,
              },
            },
          },
        };
      },
    },
  );
  const stringify = vi.spyOn(JSON, "stringify");
  try {
    const result = await reader.execute(
      session,
      "vendas",
      { ...request, pagination: { pageSize: 1000 } },
      new AbortController().signal,
      "ref",
    );
    expect(stringify.mock.calls.some(([value]) => value === result.rows)).toBe(false);
    expect(result.rows).toStrictEqual(rows);
  } finally {
    stringify.mockRestore();
  }
});
it("discards a valid page if access is revoked in flight", async () => {
  const resolve = vi
    .fn<() => Promise<ReadGrant[]>>()
    .mockResolvedValueOnce([grant])
    .mockResolvedValue([]);
  const reader = new DatasetReader(
    { resolve },
    {
      token: () => "fixture",
      check: vi.fn(),
      dispatch: async ({ command, authorizeDataset }) => {
        await authorizeDataset();
        return {
          requestId: "ref",
          response: {
            jsonrpc: "2.0",
            id: command.id,
            result: {
              rows: [],
              row_count: 0,
              truncated: false,
              pagination: {
                page: 1,
                page_size: 1,
                returned_rows: 0,
                has_next_page: false,
                has_previous_page: false,
              },
            },
          },
        };
      },
    },
  );
  await expect(
    reader.execute(session, "vendas", request, new AbortController().signal, "ref"),
  ).rejects.toMatchObject({ statusCode: 403 });
  expect(resolve).toHaveBeenCalledTimes(2);
  for (const call of [1, 2]) {
    expect(resolve).toHaveBeenNthCalledWith(call, "hash", { agentId: "a", datasetId: "vendas" });
  }
});
it("expires without accepting a replay and rejects invalid token configuration without leakage", () => {
  const store = new DatasetCursors();
  const clock = vi.spyOn(Date, "now").mockReturnValue(0);
  try {
    const cursor = store.advance(store.take("a"), "next", 1, "v1");
    clock.mockReturnValue(300000);
    expect(() => store.take("a", cursor)).toThrow(expect.objectContaining({ statusCode: 410 }));
  } finally {
    clock.mockRestore();
  }
  expect(() => parseDatasetTokens("private-value")).toThrow(/^Invalid DATASET_READ_TOKENS_JSON$/);
});
