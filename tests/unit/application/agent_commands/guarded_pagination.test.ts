import { expect, it } from "vitest";
import { assertDatasetCapabilities } from "../../../../src/application/datasets/dataset_capabilities";
import { assertCommandTransport } from "../../../../src/application/agent_commands/command_transport_guard";
import { bridgeSingleCommandSchema } from "../../../../src/shared/validators/agent_command";
const command = (
  options: Record<string, unknown>,
): ReturnType<typeof bridgeSingleCommandSchema.parse> =>
  bridgeSingleCommandSchema.parse({
    method: "sql.execute",
    id: "query",
    params: {
      sql: "SELECT id FROM vendas WHERE empresa=:empresa AND filial=:filial ORDER BY id",
      database: "fixture",
      client_token: "fixture",
      params: { empresa: 1, filial: 3 },
      expectedSource: { version: 1, dialect: "sybase", identityHash: "a".repeat(64) },
      options,
    },
  });
const extensions = { sourceIdentity: 1, sqlReadOnly: 1 };
it.each([{ page: 1, page_size: 50 }, { cursor: "opaque" }])(
  "requires exact live guarded pagination on %o",
  (page) => {
    const request = command({ read_only: true, ...page });
    for (const version of [undefined, true, "1", 2]) {
      expect(() =>
        assertDatasetCapabilities({ extensions: { ...extensions, sqlGuardedPagination: version } }),
      ).toThrow(expect.objectContaining({ code: "CAPABILITY_UNAVAILABLE" }));
    }
    assertDatasetCapabilities({ extensions: { ...extensions, sqlGuardedPagination: 1 } });
    assertCommandTransport(request, { extensions });
    assertCommandTransport(request, { extensions: { ...extensions, sqlGuardedPagination: 1 } });
    expect(request).not.toHaveProperty("params.options.max_rows");
    assertCommandTransport(command(page), { extensions: { sourceIdentity: 1 } });
    assertCommandTransport(command({ read_only: true }), { extensions });
  },
);
