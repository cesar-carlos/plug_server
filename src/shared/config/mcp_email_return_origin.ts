/** Registered MCP origin for F01 e-mail return. Empty is hub HTML (pin default). */

export const parseMcpEmailReturnOrigin = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("MCP_EMAIL_RETURN_ORIGIN must be an http(s) origin");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("MCP_EMAIL_RETURN_ORIGIN must be an http(s) origin");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("MCP_EMAIL_RETURN_ORIGIN must not include credentials");
  }
  if (parsed.pathname !== "/" && parsed.pathname !== "") {
    throw new Error("MCP_EMAIL_RETURN_ORIGIN must be an origin without path");
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    throw new Error("MCP_EMAIL_RETURN_ORIGIN must be an origin without query");
  }
  return `${parsed.protocol}//${parsed.host}`;
};
