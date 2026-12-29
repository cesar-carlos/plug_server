import { it, expect } from "vitest";
import {
  verifyPage,
  type DatasetRequest,
} from "../../../../src/application/datasets/dataset_templates";
import { DatasetCursors } from "../../../../src/application/datasets/dataset_cursors";
const request: DatasetRequest = {
  agentId: "fixture",
  parameters: { CodEmpresa: 1, DataInicial: "2026-12-01", DataFinal: "2027-01-01" },
  pagination: { pageSize: 1000 },
};
const row = { id: 1, empresa: 1, filial: 3, data_venda: "2026-12-01", valor_total: "10.00" };
const pagination = {
  page: 1,
  page_size: 1000,
  returned_rows: 1,
  has_previous_page: false,
  has_next_page: false,
};
const read = (changes: Record<string, unknown>): ReturnType<typeof verifyPage> =>
  verifyPage(
    {
      jsonrpc: "2.0",
      id: "id",
      result: { rows: [row], row_count: 1, truncated: false, pagination, ...changes },
    },
    "id",
    request,
    3,
    1,
    0,
  );
it("accepts exact driver DATE at local midnight without timezone shifts", () => {
  expect(read({ rows: [{ ...row, data_venda: "2026-12-01T00:00:00.000" }] }).rows).toEqual([row]);
});

const movement = { id: 1, empresa: 1, filial: 3, data_movimento: "2026-12-01", quantidade: -8 };
function readStock(rows: unknown[]): ReturnType<typeof verifyPage> {
  const result = {
    rows,
    row_count: rows.length,
    truncated: false,
    pagination: { ...pagination, returned_rows: rows.length },
  };
  return verifyPage({ jsonrpc: "2.0", id: "id", result }, "id", request, 3, 1, 0, "estoque-v1");
}
it("validates a full inventory page using the inventory shape without metadata", () => {
  const rows = Array.from({ length: 1000 }, (_, index) => ({ ...movement, id: index + 1 }));
  expect(readStock(rows).rows).toStrictEqual(rows);
  expect(() => readStock([...rows, { ...movement, id: 1001 }])).toThrow();
});
it("rejects swapped models, mixed pages and extra fields even without column metadata", () => {
  const invalid = expect.objectContaining({ code: "DATASET_PAGE_INVALID", statusCode: 409 });
  expect(() => read({ rows: [movement] })).toThrow(invalid);
  expect(() => readStock([row])).toThrow(invalid);
  expect(() => readStock([movement, { ...row, id: 2 }])).toThrow(invalid);
  expect(() => readStock([{ ...movement, valor_total: "1.00" }])).toThrow(invalid);
  expect(() => readStock([{ ...movement, quantidade: 1.5 }])).toThrow(invalid);
});
it.each([
  "2026-12-01T00:00:00.000Z",
  "2026-12-01T01:00:00.000",
  "2026-12-01T00:00:00.000-03:00",
  "2026-12-32",
  "2027-01-01",
  "2026-11-30",
])("rejects %s", (data_venda) => expect(() => read({ rows: [{ ...row, data_venda }] })).toThrow());
it.each([
  { truncated: true },
  { truncated: undefined },
  { row_count: 0 },
  { pagination: undefined },
  { rows: [{ ...row, filial: 2 }] },
  { rows: [{ ...row, empresa: 2 }] },
  { rows: [{ ...row, id: 9007199254740992 }] },
  { rows: [{ ...row, valor_total: "9.999" }] },
  { rows: [{ ...row, extra: "data" }] },
  { rows: [row, row], row_count: 2, pagination: { ...pagination, returned_rows: 2 } },
  { pagination: { ...pagination, has_next_page: true } },
  {
    rows: [],
    row_count: 0,
    pagination: { ...pagination, returned_rows: 0, has_next_page: true, next_cursor: "next" },
  },
])("fails closed on inconsistent result %o", (change) => expect(() => read(change)).toThrow());
it("rejects repeated native cursors, foreign bindings, schema changes and reuse", () => {
  const store = new DatasetCursors();
  const first = store.take("a");
  const token = store.advance(first, "next", 1, "schema")!;
  expect(() => store.take("other", token)).toThrow();
  const next = store.take("a", token);
  expect(() => store.take("a", token)).toThrow();
  expect(() => store.advance(next, "next", 2, "schema")).toThrow();
  expect(() => store.advance(next, null, 2, "new")).toThrow();
});
