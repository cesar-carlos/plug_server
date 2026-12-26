const envelope = { jsonrpc: "2.0", id: "legacy-sql" } as const;
const statement = { sql: "SELECT 1" };

interface LegacySqlCommand {
  readonly jsonrpc: "2.0";
  readonly id: string;
  readonly method: "sql.execute" | "sql.executeBatch" | "sql.bulkInsert";
  readonly params: Record<string, unknown>;
}

const execute = (options: Record<string, number>): LegacySqlCommand => ({
  ...envelope,
  method: "sql.execute",
  params: { ...statement, options },
});

const batch = (options: Record<string, number>, count = 1, firstOrder = 0): LegacySqlCommand => ({
  ...envelope,
  method: "sql.executeBatch",
  params: {
    commands: Array.from({ length: count }, (_, i) => ({
      ...statement,
      execution_order: firstOrder + i,
    })),
    options,
  },
});

const insert = (timeout_ms: number, type = "text", max_len = 0): LegacySqlCommand => ({
  ...envelope,
  method: "sql.bulkInsert",
  params: {
    table: "fixture",
    columns: [{ name: "value", type, max_len, nullable: true }],
    rows: [[null]],
    options: { timeout_ms },
  },
});

// Keep wire expectations independent of production constants so a changed ceiling is visible.
export const invalidLegacySqlFormats = [
  execute({ timeout_ms: 1.5 }),
  batch({ timeout_ms: 1.5 }),
  insert(1.5),
  execute({ max_rows: 1.5 }),
  batch({ max_rows: 1.5 }),
  batch({}, 1, -1),
  insert(1, "bad_type"),
  insert(1, "text", -1),
  insert(1, "text", 1.5),
];

export const exceededLegacySqlHubLimits = [
  execute({ timeout_ms: 300_001 }),
  batch({ timeout_ms: 300_001 }),
  insert(300_001),
  execute({ max_rows: 1_000_001 }),
  batch({ max_rows: 1_000_001 }),
  execute({ page: 1, page_size: 50_001 }),
  batch({}, 33),
];

export const validLegacySqlBoundaries = [
  execute({ timeout_ms: 1, max_rows: 1, page: 1, page_size: 1 }),
  execute({ timeout_ms: 300_000, max_rows: 1_000_000, page: 1, page_size: 50_000 }),
  batch({ timeout_ms: 1, max_rows: 1 }),
  batch({ timeout_ms: 300_000, max_rows: 1_000_000 }, 32),
  insert(300_000),
  ...["i32", "i64", "text", "decimal", "binary", "timestamp"].map((type) => insert(1, type)),
];
