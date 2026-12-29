import { z } from "zod";
import { AppError } from "../../shared/errors/app_error";
import {
  sqlColumnMetadataSchema,
  isGuardedQueryResponse,
} from "../../shared/validators/sql_query_metadata";
import { isRecord } from "../../shared/utils/rpc_types";
import { AgentThrottle } from "./dataset_rate_limit";
import type { ReadGrant, Template } from "../../domain/ports/dataset.port";
import {
  bridgeSingleCommandSchema,
  type BridgeSingleCommand,
} from "../../shared/validators/agent_command";

const sales = {
  id: "vendas",
  name: "Vendas",
  group: "Comercial",
  description: "Vendas por empresa, filial e período",
  readOnly: true,
  schemaVersion: 1,
  parameters: [
    { name: "CodEmpresa", type: "integer", required: true },
    { name: "CodFilial", type: "integer", required: false },
    { name: "DataInicial", type: "date", required: true },
    { name: "DataFinal", type: "date", required: true },
  ],
  columns: [
    { name: "id", type: "integer", nullable: false },
    { name: "empresa", type: "integer", nullable: false },
    { name: "filial", type: "integer", nullable: false },
    { name: "data_venda", type: "date", nullable: false },
    { name: "valor_total", type: "decimal", scale: 2, encoding: "string", nullable: false },
  ],
} as const;
export interface DatasetRequest {
  agentId: string;
  parameters: {
    CodEmpresa: number;
    CodFilial?: number | undefined;
    DataInicial: string;
    DataFinal: string;
  };
  pagination: { pageSize: number; cursor?: string | null | undefined };
}
const salesSql =
  "SELECT id, empresa, filial, data_venda, valor_total FROM bi.vendas WHERE empresa = :empresa AND filial = :filial AND data_venda >= :inicio AND data_venda < :fim ORDER BY id";
const inventorySql =
  "SELECT id, empresa, filial, data_movimento, quantidade FROM bi.estoque WHERE empresa = :empresa AND filial = :filial AND data_movimento >= :inicio AND data_movimento < :fim ORDER BY id";
const inventory = {
  ...sales,
  id: "estoque",
  name: "Estoque",
  group: "Logística",
  description: "Movimentos de estoque por empresa, filial e período",
  columns: [
    ...sales.columns.slice(0, 3),
    { name: "data_movimento", type: "date", nullable: false },
    { name: "quantidade", type: "integer", nullable: false },
  ],
} as const;
const definitions = {
  "vendas-v1": { sql: salesSql, detail: sales },
  "estoque-v1": { sql: inventorySql, detail: inventory },
} satisfies Record<Template, unknown>;
type Detail = Omit<(typeof definitions)[Template]["detail"], "id"> & {
  id: string;
  agentId: string;
};
export function describeDataset(grant: ReadGrant): Detail {
  return { ...definitions[grant.template].detail, id: grant.datasetId, agentId: grant.agentId };
}
export function readCommand(
  grant: ReadGrant,
  request: DatasetRequest,
  token: string,
  id: string,
  cursor?: string,
): BridgeSingleCommand {
  return bridgeSingleCommandSchema.parse({
    method: "sql.execute",
    id,
    params: {
      sql: definitions[grant.template].sql,
      client_token: token,
      database: grant.database,
      expectedSource: { version: 1, dialect: grant.dialect, identityHash: grant.identityHash },
      params: {
        empresa: grant.company,
        filial: grant.branch,
        inicio: request.parameters.DataInicial,
        fim: request.parameters.DataFinal,
      },
      options: {
        read_only: true,
        // The agent checks the materialization budget separately from pagination, even with a cursor.
        max_rows: request.pagination.pageSize,
        ...(cursor ? { cursor } : { page: 1, page_size: request.pagination.pageSize }),
      },
    },
  });
}

const money = z
  .union([
    z.string().regex(/^-?(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/),
    z
      .number()
      .finite()
      .refine((n) => Number.isSafeInteger(Math.round(n * 100)) && Math.round(n * 100) / 100 === n),
  ])
  .transform((v) => {
    const [whole, fraction = ""] = String(v).split(".");
    return whole + "." + fraction.padEnd(2, "0");
  });
const localDate = z
  .string()
  .transform((value) => value.replace(/T00:00:00\.000$/, ""))
  .pipe(z.iso.date());
const sale = z.strictObject({
  id: z.number().int().positive(),
  empresa: z.number().int().positive(),
  filial: z.number().int().positive(),
  data_venda: localDate,
  valor_total: money,
});
const stock = sale
  .omit({ data_venda: true, valor_total: true })
  .extend({ data_movimento: localDate, quantidade: z.number().int() });
const page = z.object({
  truncated: z.literal(false),
  column_metadata: z.array(sqlColumnMetadataSchema).max(64).optional(),
  pagination: z.object({
    page: z.number().int(),
    page_size: z.number().int(),
    returned_rows: z.number().int(),
    has_next_page: z.boolean(),
    has_previous_page: z.boolean(),
    current_cursor: z.string().max(16512).nullish(),
    next_cursor: z.string().min(1).max(16512).regex(/\S/).nullish(),
  }),
});
// Select once per page from the authorized template, never from the agent's row shape.
const pages = {
  "vendas-v1": page.extend({ rows: z.array(sale).max(1000) }),
  "estoque-v1": page.extend({ rows: z.array(stock).max(1000) }),
} satisfies Record<Template, z.ZodType>;
type VerifiedPage = z.infer<(typeof pages)[Template]>;
export function invalidPage(): never {
  throw new AppError("The dataset page is incomplete or inconsistent.", {
    statusCode: 409,
    code: "DATASET_PAGE_INVALID",
  });
}
export function verifyPage(
  response: unknown,
  id: string,
  request: DatasetRequest,
  branch: number,
  number: number,
  last: number,
  template: Template = "vendas-v1",
  native?: string,
): VerifiedPage {
  if (!isRecord(response) || !isGuardedQueryResponse("sql.execute", response) || response.id !== id)
    invalidPage();
  if (isRecord(response.error) && response.error.code === -32013)
    throw new AgentThrottle(response.error.data);
  if ("error" in response)
    throw new AppError("Dataset read refused.", {
      statusCode: 422,
      code: "DATASET_RPC_ERROR",
      details: { retryable: false },
    });
  const parsed = pages[template].safeParse(response.result);
  if (!parsed.success) invalidPage();
  const result = parsed.data;
  const p = result.pagination;
  if (
    p.page !== number ||
    (p.current_cursor != null && p.current_cursor !== native) ||
    p.page_size !== request.pagination.pageSize ||
    result.rows.length > p.page_size ||
    p.returned_rows !== result.rows.length ||
    p.has_previous_page !== number > 1 ||
    p.has_next_page !== (p.next_cursor != null) ||
    (!result.rows.length && (p.has_next_page || number > 1))
  )
    invalidPage();
  if (
    (result.column_metadata &&
      result.column_metadata.length !== definitions[template].detail.columns.length) ||
    result.column_metadata?.some(
      (c, i) =>
        c.name !== definitions[template].detail.columns[i]?.name ||
        (c.ordinal !== undefined && c.ordinal !== i + 1) ||
        (c.name === "valor_total" && c.scale !== undefined && c.scale !== 2),
    )
  )
    invalidPage();
  let previous = last;
  const filters = request.parameters;
  for (const item of result.rows) {
    const date = "data_venda" in item ? item.data_venda : item.data_movimento;
    if (
      item.id <= previous ||
      item.empresa !== filters.CodEmpresa ||
      item.filial !== branch ||
      date < filters.DataInicial ||
      date >= filters.DataFinal
    )
      invalidPage();
    previous = item.id;
  }
  return result;
}
