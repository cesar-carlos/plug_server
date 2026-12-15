import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("rejects immediate writes without a persistent directory", async () => {
  vi.resetModules();
  vi.stubEnv("SOCKET_AUDIT_SPOOL_IMMEDIATE", "true");
  vi.stubEnv("SOCKET_AUDIT_SPOOL_DIR", "");
  await expect(import("../../../../src/shared/config/env")).rejects.toThrow(
    /Immediate audit requires SOCKET_AUDIT_SPOOL_DIR/,
  );
});

it.each([
  ["512", 512],
  ["20000", 20000],
] as const)("accepts a file limit of %s", async (value, expected) => {
  vi.stubEnv("SOCKET_AUDIT_SPOOL_MAX_FILES", value);
  const { env } = await import("../../../../src/shared/config/env");
  expect(env.socketAuditSpoolMaxFiles).toBe(expected);
});
it.each(["20001", "0"])("rejects a file limit of %s", async (value) => {
  vi.stubEnv("SOCKET_AUDIT_SPOOL_MAX_FILES", value);
  await expect(import("../../../../src/shared/config/env")).rejects.toThrow(
    /SOCKET_AUDIT_SPOOL_MAX_FILES/,
  );
});
