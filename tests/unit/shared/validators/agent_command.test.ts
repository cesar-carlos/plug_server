import { describe, expect, it } from "vitest";

import {
  AGENT_ACTION_GET_EXECUTION_MAX_OUTPUT_BYTES,
  AGENT_CLIENT_TOKEN_CARRIER_PARAMS_JSON_MAX_BYTES,
  AGENT_RPC_DISCOVER_PARAMS_JSON_MAX_BYTES,
  AGENT_SQL_BULK_INSERT_MAX_JSON_BYTES,
  AGENT_SQL_BULK_INSERT_MAX_ROWS,
  AGENT_SQL_MAX_UTF8_BYTES,
  AGENT_SQL_NAMED_PARAMS_JSON_MAX_BYTES,
  agentCommandBodySchema,
} from "../../../../src/shared/validators/agent_command";

describe("agentCommandBodySchema", () => {
  it("rejects a blank JSON-RPC id instead of treating the request as a notification", () => {
    const body = (id: string | null): unknown => ({
      agentId: "agent",
      command: { id, method: "rpc.discover" },
    });
    expect(agentCommandBodySchema.safeParse(body(" \t ")).success).toBe(false);
    expect(agentCommandBodySchema.parse(body("  significant  ")).command).toMatchObject({
      id: "  significant  ",
    });
    expect(agentCommandBodySchema.parse(body(null)).command).toMatchObject({ id: null });
  });

  it("rejects explicit blank api_version and keeps numeric/omitted ids", () => {
    const command = { method: "rpc.discover" };
    const body = { agentId: "agent", command };
    expect(
      agentCommandBodySchema.safeParse({ ...body, command: { ...command, api_version: "  " } })
        .success,
    ).toBe(false);
    expect(
      agentCommandBodySchema.safeParse({ ...body, command: { ...command, id: "\n" } }).success,
    ).toBe(false);
    expect(agentCommandBodySchema.parse(body).command).not.toHaveProperty("id");
    expect(
      agentCommandBodySchema.parse({ ...body, command: { ...command, id: 0 } }).command,
    ).toMatchObject({ id: 0 });
  });

  it("should accept optional payloadFrameCompression", () => {
    for (const payloadFrameCompression of ["default", "none", "always"] as const) {
      const parsed = agentCommandBodySchema.safeParse({
        agentId: "agent-1",
        payloadFrameCompression,
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: "q1",
          params: { sql: "SELECT 1", client_token: "t" },
        },
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.payloadFrameCompression).toBe(payloadFrameCompression);
      }
    }
  });

  it("should accept optional requestServerTimings boolean opt-in", () => {
    for (const flag of [true, false]) {
      const parsed = agentCommandBodySchema.safeParse({
        agentId: "agent-1",
        requestServerTimings: flag,
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: "q1",
          params: { sql: "SELECT 1", client_token: "t" },
        },
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.requestServerTimings).toBe(flag);
      }
    }
  });

  it("should default requestServerTimings to undefined when omitted", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q1",
        params: { sql: "SELECT 1", client_token: "t" },
      },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.requestServerTimings).toBeUndefined();
    }
  });

  it("should reject non-boolean requestServerTimings", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      requestServerTimings: "yes",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q1",
        params: { sql: "SELECT 1", client_token: "t" },
      },
    });
    expect(parsed.success).toBe(false);
  });

  it("should reject invalid payloadFrameCompression", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      payloadFrameCompression: "maybe",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q1",
        params: { sql: "SELECT 1", client_token: "t" },
      },
    });
    expect(parsed.success).toBe(false);
  });

  it("should accept sql.execute without token carrier for optional-agent-auth mode", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q-without-token",
        params: {
          sql: "SELECT 1",
        },
      },
    });

    expect(parsed.success).toBe(true);
  });

  it("should accept single command with id omitted (bridge assigns UUID before dispatch)", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        params: {
          sql: "SELECT 1",
          client_token: "token-value",
        },
      },
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(Array.isArray(parsed.data.command)).toBe(false);
      if (!Array.isArray(parsed.data.command)) {
        expect("id" in parsed.data.command).toBe(false);
      }
    }
  });

  it("should accept JSON-RPC batch with explicit null id notification and string ids", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: [
        {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: "q1",
          params: {
            sql: "SELECT 1",
            client_token: "token-value",
          },
        },
        {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: null,
          params: {
            sql: "INSERT INTO logs (msg) VALUES ('ok')",
            client_token: "token-value",
          },
        },
      ],
    });

    expect(parsed.success).toBe(true);
  });

  it("should reject batch with duplicate ids", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: [
        {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: "dup-id",
          params: {
            sql: "SELECT 1",
            client_token: "token-value",
          },
        },
        {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: "dup-id",
          params: {
            sql: "SELECT 2",
            client_token: "token-value",
          },
        },
      ],
    });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(
        parsed.error.issues.some((issue) => issue.message.includes("Batch ids must be unique")),
      ).toBe(true);
    }
  });

  it("should treat numeric and string JSON-RPC ids as distinct in a batch", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: [
        {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: 1,
          params: {
            sql: "SELECT 1",
            client_token: "token-value",
          },
        },
        {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: "1",
          params: {
            sql: "SELECT 2",
            client_token: "token-value",
          },
        },
      ],
    });

    expect(parsed.success).toBe(true);
  });

  it("should reject top-level pagination for batch commands", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      pagination: {
        page: 1,
        pageSize: 100,
      },
      command: [
        {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: "q1",
          params: {
            sql: "SELECT 1",
            client_token: "token-value",
          },
        },
      ],
    });

    expect(parsed.success).toBe(false);
  });

  it("should reject multi_result combined with named params", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q1",
        params: {
          sql: "SELECT * FROM users",
          params: { id: 1 },
          client_token: "token-value",
          options: {
            multi_result: true,
          },
        },
      },
    });

    expect(parsed.success).toBe(false);
  });

  it("should reject top-level pagination combined with options.multi_result", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      pagination: {
        page: 1,
        pageSize: 100,
      },
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q1",
        params: {
          sql: "SELECT 1",
          options: {
            multi_result: true,
          },
        },
      },
    });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(
        parsed.error.issues.some((issue) =>
          issue.message.includes(
            "`pagination` cannot be combined with `options.multi_result=true`",
          ),
        ),
      ).toBe(true);
    }
  });

  it("should accept api_version/meta extensions in command envelope", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q-meta",
        api_version: "2.5",
        meta: {
          traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00",
          tracestate: "vendor=value",
        },
        params: {
          sql: "SELECT 1",
        },
      },
    });

    expect(parsed.success).toBe(true);
  });

  it("should accept meta.outbound_compression when valid", () => {
    for (const outbound_compression of ["none", "gzip", "auto"] as const) {
      const parsed = agentCommandBodySchema.safeParse({
        agentId: "agent-1",
        command: {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: `q-oc-${outbound_compression}`,
          meta: { outbound_compression },
          params: { sql: "SELECT 1", client_token: "t" },
        },
      });
      expect(parsed.success).toBe(true);
    }
  });

  it("should reject meta.outbound_compression when not none|gzip|auto", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q-oc-bad",
        meta: { outbound_compression: "brotli" },
        params: { sql: "SELECT 1", client_token: "t" },
      },
    });
    expect(parsed.success).toBe(false);
  });

  it("should accept execution_mode preserve", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q-preserve",
        params: {
          sql: "SELECT * FROM users LIMIT 10",
          client_token: "token-value",
          options: {
            execution_mode: "preserve",
          },
        },
      },
    });

    expect(parsed.success).toBe(true);
  });

  it("should accept preserve_sql (legacy alias)", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q-preserve-sql",
        params: {
          sql: "SELECT 1",
          client_token: "token-value",
          options: {
            preserve_sql: true,
          },
        },
      },
    });

    expect(parsed.success).toBe(true);
  });

  it("should accept prefer_db_streaming on sql.execute options", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q-prefer-db-streaming",
        params: {
          sql: "SELECT * FROM large_table",
          client_token: "token-value",
          options: {
            prefer_db_streaming: true,
          },
        },
      },
    });

    expect(parsed.success).toBe(true);
  });

  it("should accept max_parallel_read_only_batch_items on sql.executeBatch options", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.executeBatch",
        id: "batch-parallel-read",
        params: {
          commands: [{ sql: "SELECT 1" }, { sql: "SELECT 2" }],
          client_token: "token-value",
          options: {
            max_parallel_read_only_batch_items: 2,
          },
        },
      },
    });

    expect(parsed.success).toBe(true);
  });

  it("should reject execution_mode preserve combined with pagination", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q1",
        params: {
          sql: "SELECT * FROM users",
          client_token: "token-value",
          options: {
            execution_mode: "preserve",
            page: 1,
            page_size: 100,
          },
        },
      },
    });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(
        parsed.error.issues.some((issue) =>
          issue.message.includes("cannot be combined with `page`, `page_size` or `cursor`"),
        ),
      ).toBe(true);
    }
  });

  it("should reject top-level pagination combined with execution_mode preserve", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      pagination: {
        page: 1,
        pageSize: 100,
      },
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q1",
        params: {
          sql: "SELECT 1",
          client_token: "token-value",
          options: {
            execution_mode: "preserve",
          },
        },
      },
    });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(
        parsed.error.issues.some((issue) =>
          issue.message.includes(
            "`pagination` cannot be combined with `options.execution_mode=preserve`",
          ),
        ),
      ).toBe(true);
    }
  });

  it("should reject execution_mode managed combined with preserve_sql true", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q1",
        params: {
          sql: "SELECT 1",
          client_token: "token-value",
          options: {
            execution_mode: "managed",
            preserve_sql: true,
          },
        },
      },
    });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(
        parsed.error.issues.some((issue) =>
          issue.message.includes(
            "`execution_mode: managed` cannot be combined with `preserve_sql: true`",
          ),
        ),
      ).toBe(true);
    }
  });

  it("should reject timeout_ms exceeding AGENT_TIMEOUT_MS_LIMIT", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q1",
        params: {
          sql: "SELECT 1",
          client_token: "token-value",
          options: { timeout_ms: 400_000 },
        },
      },
    });

    expect(parsed.success).toBe(false);
  });

  it("should reject page_size exceeding AGENT_PAGE_SIZE_LIMIT", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q1",
        params: {
          sql: "SELECT 1",
          client_token: "token-value",
          options: { page: 1, page_size: 60_000 },
        },
      },
    });

    expect(parsed.success).toBe(false);
  });

  it("should reject max_rows exceeding AGENT_MAX_ROWS_LIMIT", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q1",
        params: {
          sql: "SELECT 1",
          client_token: "token-value",
          options: { max_rows: 2_000_000 },
        },
      },
    });

    expect(parsed.success).toBe(false);
  });

  it("should reject invalid api_version/meta envelope types", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q-invalid-meta",
        api_version: 24,
        meta: "not-an-object",
        params: {
          sql: "SELECT 1",
        },
      },
    });

    expect(parsed.success).toBe(false);
  });

  it("should reject sql.execute when SQL exceeds max UTF-8 bytes", () => {
    const sql = `${"a".repeat(AGENT_SQL_MAX_UTF8_BYTES)}é`;
    expect(Buffer.byteLength(sql, "utf8")).toBeGreaterThan(AGENT_SQL_MAX_UTF8_BYTES);
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q1",
        params: { sql, client_token: "t" },
      },
    });
    expect(parsed.success).toBe(false);
  });

  it("should reject sql.execute when named params JSON exceeds max UTF-8 bytes", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.execute",
        id: "q1",
        params: {
          sql: "SELECT 1",
          client_token: "t",
          params: { p: "x".repeat(AGENT_SQL_NAMED_PARAMS_JSON_MAX_BYTES + 1) },
        },
      },
    });
    expect(parsed.success).toBe(false);
  });

  it("should reject rpc.discover when params JSON exceeds max UTF-8 bytes", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "rpc.discover",
        id: "d1",
        params: { k: "y".repeat(AGENT_RPC_DISCOVER_PARAMS_JSON_MAX_BYTES + 1) },
      },
    });
    expect(parsed.success).toBe(false);
  });

  it("should reject client_token.getPolicy when params JSON exceeds token-carrier max UTF-8 bytes", () => {
    const hugeToken = "z".repeat(AGENT_CLIENT_TOKEN_CARRIER_PARAMS_JSON_MAX_BYTES);
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "client_token.getPolicy",
        id: "gp1",
        params: { client_token: hugeToken },
      },
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const combined = parsed.error.issues.map((i) => i.message).join(" ");
      expect(combined).toContain("client_token.getPolicy");
    }
  });

  it("should accept JSON-RPC batch mixing client_token.getPolicy and sql.execute", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: [
        {
          jsonrpc: "2.0",
          method: "client_token.getPolicy",
          id: "p1",
          params: { client_token: "tok" },
        },
        {
          jsonrpc: "2.0",
          method: "sql.execute",
          id: "q1",
          params: { sql: "SELECT 1", client_token: "tok" },
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it("should reject sql.executeBatch item when SQL exceeds max UTF-8 bytes", () => {
    const sql = `${"b".repeat(AGENT_SQL_MAX_UTF8_BYTES)}é`;
    expect(Buffer.byteLength(sql, "utf8")).toBeGreaterThan(AGENT_SQL_MAX_UTF8_BYTES);
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.executeBatch",
        id: "b1",
        params: {
          commands: [{ sql }],
          client_token: "t",
        },
      },
    });
    expect(parsed.success).toBe(false);
  });

  it("should reject sql.bulkInsert when a row length differs from columns", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.bulkInsert",
        id: "bulk-1",
        params: {
          table: "target_table",
          columns: [
            { name: "id", type: "i64" },
            { name: "name", type: "text" },
          ],
          rows: [[1, "Ada"], [2]],
          client_token: "t",
        },
      },
    });
    expect(parsed.success).toBe(false);
  });

  it("should reject sql.bulkInsert when rows exceed configured cap", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.bulkInsert",
        id: "bulk-too-many-rows",
        params: {
          table: "target_table",
          columns: [{ name: "id", type: "i64" }],
          rows: Array.from({ length: AGENT_SQL_BULK_INSERT_MAX_ROWS + 1 }, (_, index) => [index]),
          client_token: "t",
        },
      },
    });
    expect(parsed.success).toBe(false);
  });

  it("should reject sql.bulkInsert when serialized params exceed configured cap", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "sql.bulkInsert",
        id: "bulk-too-large",
        params: {
          table: "target_table",
          columns: [{ name: "payload", type: "text" }],
          rows: [["x".repeat(AGENT_SQL_BULK_INSERT_MAX_JSON_BYTES + 1)]],
          client_token: "t",
        },
      },
    });
    expect(parsed.success).toBe(false);
  });

  it("should accept agent.action.run with published params and token aliases", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "agent.action.run",
        id: "action-run-1",
        params: {
          action_id: "action-1",
          idempotency_key: "idem-run-1",
          trigger_id: "remote-trigger-1",
          trace_id: "trace-run-1",
          requested_by: "hub-user",
          clientToken: "token-value",
        },
      },
    });

    expect(parsed.success).toBe(true);
  });

  it("should reject agent.action.run when inline context is sent", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "agent.action.run",
        id: "action-run-context",
        params: {
          action_id: "action-1",
          idempotency_key: "idem-run-1",
          context: { unsafe: true },
          client_token: "token-value",
        },
      },
    });

    expect(parsed.success).toBe(false);
  });

  it("should accept agent.action.validateRun with published params", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "agent.action.validateRun",
        id: "action-validate-1",
        params: {
          action_id: "action-1",
          idempotency_key: "idem-validate-1",
          requested_by: "hub-user",
          auth: "token-value",
        },
      },
    });

    expect(parsed.success).toBe(true);
  });

  it("should reject agent.action.cancel without execution_id", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "agent.action.cancel",
        id: "action-cancel-1",
        params: {
          trace_id: "trace-cancel-1",
          client_token: "token-value",
        },
      },
    });

    expect(parsed.success).toBe(false);
  });

  it("should accept agent.action.getExecution with output paging fields", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "agent.action.getExecution",
        id: "action-get-1",
        params: {
          execution_id: "exec-1",
          include_output: true,
          stdout_cursor: 0,
          output_offset: 16,
          stderr_offset: 32,
          max_output_bytes: 4096,
          client_token: "token-value",
        },
      },
    });

    expect(parsed.success).toBe(true);
  });

  it("should reject agent.action.getExecution when max_output_bytes exceeds the published cap", () => {
    const parsed = agentCommandBodySchema.safeParse({
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        method: "agent.action.getExecution",
        id: "action-get-too-large",
        params: {
          execution_id: "exec-1",
          max_output_bytes: AGENT_ACTION_GET_EXECUTION_MAX_OUTPUT_BYTES + 1,
          client_token: "token-value",
        },
      },
    });

    expect(parsed.success).toBe(false);
  });
});
