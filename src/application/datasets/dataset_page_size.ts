import { serviceUnavailable } from "../../shared/errors/http_errors";
import type { verifyPage } from "./dataset_templates";

type Rows = ReturnType<typeof verifyPage>["rows"];
const maxBytes = 1024 * 1024;
const maxEscapeBytes = 6; // JSON can escape a UTF-16 code unit as \uXXXX.

// Strict validated rows have only safe integers and the strings counted below.
// Keep the keys checked against the output types as the templates evolve.
const integers = {
  id: Number.MAX_SAFE_INTEGER,
  empresa: Number.MAX_SAFE_INTEGER,
  filial: Number.MAX_SAFE_INTEGER,
};
const saleBytes = Buffer.byteLength(
  JSON.stringify({
    ...integers,
    data_venda: "",
    valor_total: "",
  } satisfies Extract<Rows[number], { data_venda: string }>),
);
const stockBytes = Buffer.byteLength(
  JSON.stringify({
    ...integers,
    data_movimento: "",
    quantidade: Number.MIN_SAFE_INTEGER,
  } satisfies Extract<Rows[number], { data_movimento: string }>),
);

/** Only call after verifyPage. Near the limit, use the exact canonical byte count. */
export function assertDatasetPageSize(rows: Rows): void {
  let upperBound = 2 + Math.max(0, rows.length - 1); // brackets and commas
  for (const item of rows) {
    upperBound +=
      "data_venda" in item
        ? saleBytes + maxEscapeBytes * (item.data_venda.length + item.valor_total.length)
        : stockBytes + maxEscapeBytes * item.data_movimento.length;
  }
  if (upperBound > maxBytes && Buffer.byteLength(JSON.stringify(rows)) > maxBytes)
    throw serviceUnavailable();
}
