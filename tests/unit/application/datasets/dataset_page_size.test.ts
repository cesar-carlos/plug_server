import { expect, it } from "vitest";
import { assertDatasetPageSize } from "../../../../src/application/datasets/dataset_page_size";

// Exercise the fallback independently of the stricter current field length constraints.
it("keeps the exact 1 MiB boundary even for escaped or multibyte text", () => {
  const row = { id: 1, empresa: 1, filial: 3, data_venda: "2026-12-01", valor_total: "ç\u0000" };
  const remaining = 1024 * 1024 - Buffer.byteLength(JSON.stringify([row]));
  row.valor_total += "1".repeat(remaining);
  expect(() => assertDatasetPageSize([row])).not.toThrow();
  row.valor_total += "0";
  expect(() => assertDatasetPageSize([row])).toThrow(expect.objectContaining({ statusCode: 503 }));
});
it("guards inventory pages and includes all rows in the budget", () => {
  const movement = {
    id: Number.MAX_SAFE_INTEGER,
    empresa: 1,
    filial: 3,
    data_movimento: "\u0000".repeat(90_000),
    quantidade: Number.MIN_SAFE_INTEGER,
  };
  expect(() => assertDatasetPageSize([movement])).not.toThrow();
  expect(() => assertDatasetPageSize([movement, movement])).toThrow(
    expect.objectContaining({ statusCode: 503 }),
  );
});
