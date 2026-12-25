import { isRecord } from "../../src/shared/utils/rpc_types";

// The fixture registers every detail socket locally with no negotiated extensions.
// Only the paired 2.3.0 baseline predates both capability fields.
export function restBenchResponseShape(
  name: string,
  responses: readonly unknown[],
  comparisonBaseVersion?: string,
): readonly unknown[] {
  if (name !== "refresh_mixed" && name !== "refresh_saturated") return responses;
  const legacy = comparisonBaseVersion === "2.3.0";
  if (responses.length !== (name === "refresh_mixed" ? 2 : 9))
    throw new Error(`${name}: unexpected detail count`);
  return responses.map((entry, index) => {
    if (index === 0) return entry;
    if (!isRecord(entry) || !isRecord(entry.data) || !isRecord(entry.data.agent))
      throw new Error(`${name}: invalid agent detail envelope`);
    const agent = entry.data.agent;
    const { capabilityScope, sourceDiscovery, ...common } = agent;
    const matches = legacy
      ? !Object.hasOwn(agent, "capabilityScope") && !Object.hasOwn(agent, "sourceDiscovery")
      : capabilityScope === "local" && sourceDiscovery === null;
    if (!matches || agent.isHubConnected !== true)
      throw new Error(`${name}: unexpected detail capabilities for the local fixture`);
    return {
      ...entry,
      data: {
        ...entry.data,
        agent: { ...common, capabilityScope: "local", sourceDiscovery: null },
      },
    };
  });
}
