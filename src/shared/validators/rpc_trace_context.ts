import { z } from "zod";

// Match plug_agente TraceContextValidator, including case-insensitive hex and tenant keys.
const traceParent = /^[\da-f]{2}-[\da-f]{32}-[\da-f]{16}-[\da-f]{2}$/i;
const memberKey = /^[a-z0-9][_a-z0-9*/-]{0,240}(?:@[a-z0-9][_a-z0-9*/-]{0,13})?$/;
const memberValue = /^[\x20-\x7e]{1,256}$/;
const maxStateLength = 512;
const maxMembers = 32;

const isTraceState = (value: string): boolean => {
  if (value.length > maxStateLength) return false;
  const members = value.split(",");
  return (
    members.length <= maxMembers &&
    members.every((member) => {
      const entry = member.trim();
      const separator = entry.indexOf("=");
      return (
        separator > 0 &&
        memberKey.test(entry.slice(0, separator)) &&
        memberValue.test(entry.slice(separator + 1))
      );
    })
  );
};

export const traceParentSchema = z.string().trim().regex(traceParent, "Invalid traceparent");
export const traceStateSchema = z.string().trim().refine(isTraceState, "Invalid tracestate");
