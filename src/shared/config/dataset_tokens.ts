import { z } from "zod";
const binding = z.strictObject({
  agentId: z.uuid(),
  clientId: z.uuid(),
  ownerId: z.uuid(),
  identityHash: z.string().regex(/^[a-f0-9]{64}$/),
  token: z.string().regex(/^\S+$/).max(8192),
});
type Binding = z.infer<typeof binding>;
export function parseDatasetTokens(raw: string): ReadonlyMap<string, Binding> {
  const result = new Map<string, Binding>();
  const tokens = new Set<string>();
  try {
    for (const item of z
      .array(binding)
      .max(1000)
      .parse(JSON.parse(raw || "[]"))) {
      const key = item.agentId + ":" + item.clientId + ":" + item.identityHash;
      if (result.has(key) || tokens.has(item.token)) throw new Error("Duplicate binding");
      result.set(key, item);
      tokens.add(item.token);
    }
    return result;
  } catch {
    throw new Error("Invalid DATASET_READ_TOKENS_JSON");
  }
}
