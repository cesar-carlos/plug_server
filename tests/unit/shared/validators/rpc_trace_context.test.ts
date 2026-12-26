import { describe, expect, it } from "vitest";
import { bridgeCommandSchema } from "../../../../src/shared/validators/agent_command";
import { validateAndNormalizeRelayCommand } from "../../../../src/presentation/socket/hub/relay/relay_command_validation";

const parent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
const members = (count: number): string =>
  Array.from({ length: count }, (_, i) => "v" + i + "=ok").join(",");
const state512 = "a=" + "v".repeat(256) + ",b=" + "v".repeat(251);
const command = (meta: Record<string, string>): Record<string, unknown> => ({
  jsonrpc: "2.0",
  method: "rpc.discover",
  id: "trace",
  meta,
});

describe("agent trace context parity", () => {
  it.each(["trace_id", "request_id", "agent_id"])(
    "rejects whitespace-only %s before replacement",
    (field) => {
      expect(bridgeCommandSchema.safeParse(command({ [field]: " \t " })).success).toBe(false);
      expect(bridgeCommandSchema.parse(command({ [field]: " valid " }))).toMatchObject({
        meta: { [field]: "valid" },
      });
    },
  );
  it.each(["wrong", parent + "0", parent.replace("f", "z")])(
    "rejects malformed traceparent %s",
    (traceparent) => {
      expect(bridgeCommandSchema.safeParse(command({ traceparent })).success).toBe(false);
    },
  );
  it.each([
    "invalid",
    "a=",
    "a=x,,b=y",
    "A=x",
    "a=x\nb",
    "a=é",
    "a@" + "b".repeat(15) + "=v",
    "a".repeat(242) + "=x",
    members(33),
    "a=" + "x".repeat(257),
    state512 + "x",
  ])("rejects invalid tracestate %s in a batch", (tracestate) => {
    expect(bridgeCommandSchema.safeParse([command({ tracestate })]).success).toBe(false);
  });
  it("blocks invalid W3C metadata on relay ingress", () => {
    expect(() => validateAndNormalizeRelayCommand(command({ traceparent: "malformed" }))).toThrow();
  });
  it.each([
    state512,
    members(32),
    "a".repeat(241) + "@" + "b".repeat(14) + "=a=b",
    "a=1, b=two words",
  ])("accepts agent-compatible trace boundaries %s", (tracestate) => {
    const meta = { traceparent: parent.toUpperCase(), tracestate };
    expect(bridgeCommandSchema.parse(command(meta))).toMatchObject({ meta });
  });
});
