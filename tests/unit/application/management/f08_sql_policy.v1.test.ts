import { describe, expect, it } from "vitest";
import { supportedAgentRpcMethods } from "../../../../src/shared/validators/agent_command";
import {
  GESTAO_F08_EXTENSIONS,
  GESTAO_F08_RPC,
  batchWriteRequiresExtension,
  bulkInsertAvailable,
  cancelAllowedAfterRotation,
  classifyPublishedBatch,
} from "../../../../src/application/management/f08_sql_policy.v1";

describe("F08 hub SQL policy v1 (R015–R022)", () => {
  it("lists R015–R022 in the pin validator without changing production dispatch", () => {
    for (const method of GESTAO_F08_RPC) {
      expect(supportedAgentRpcMethods).toContain(method);
    }
    expect(GESTAO_F08_EXTENSIONS).toContain("f08.bulkInsert.atomicity.v1");
    expect(GESTAO_F08_EXTENSIONS).toContain("f08.executeBatch.write.v1");
  });

  it("classifies published read batches as read_only", () => {
    expect(classifyPublishedBatch(["select", "select"])).toBe("read_only");
    expect(batchWriteRequiresExtension("read_only")).toBe(false);
  });

  it("refuses mixed or write batches until the write contract exists", () => {
    expect(classifyPublishedBatch(["select", "insert"])).toBe("mixed_or_write");
    expect(classifyPublishedBatch(["update"])).toBe("mixed_or_write");
    expect(batchWriteRequiresExtension("mixed_or_write")).toBe(true);
  });

  it("refuses bulkInsert even with atomicity alone when source verification and durable receipts are absent", () => {
    expect(bulkInsertAvailable(false)).toBe(false);
    expect(bulkInsertAvailable(true)).toBe(false);
  });

  it("does not allow cancel after credential rotation", () => {
    expect(cancelAllowedAfterRotation("abc", "abc", false)).toBe(true);
    expect(cancelAllowedAfterRotation("abc", "def", true)).toBe(false);
    expect(cancelAllowedAfterRotation("abc", "abc", true)).toBe(false);
    expect(cancelAllowedAfterRotation("", "", false)).toBe(false);
  });
});
