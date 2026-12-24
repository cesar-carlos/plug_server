/** Missing flag never activates the management surface. */
export const managementOrigins = (enabled: boolean, value: string): ReadonlySet<string> => {
  if (!enabled) return new Set();
  const origins = new Set<string>();
  for (const raw of value.split(",")) {
    const text = raw.trim();
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      throw new Error("MCP_MANAGEMENT_ORIGINS requires explicit HTTPS origins");
    }
    if (
      url.protocol !== "https:" ||
      url.origin !== text ||
      url.hostname.includes("*") ||
      text.length > 256
    )
      throw new Error("MCP_MANAGEMENT_ORIGINS requires canonical HTTPS origins");
    origins.add(text);
  }
  return origins;
};
