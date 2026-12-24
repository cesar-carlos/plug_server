/**
 * Isolated I02 hub listen port. Never 5188 (persona browser hub) or 5288 (MCP Q01/I01/I02).
 * This is not production compose and does not mount /management/*.
 */
export const GESTAO_I02_HUB_HOST = "127.0.0.1" as const;
export const GESTAO_I02_HUB_PORT = 5388 as const;

export const gestaoI02HubPort = (): number => {
  const raw = process.env.GESTAO_I02_HUB_PORT?.trim();
  const port = raw ? Number.parseInt(raw, 10) : GESTAO_I02_HUB_PORT;
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error("GESTAO_I02_HUB_PORT inválido.");
  }
  if (port === 5188 || port === 5288) {
    throw new Error("Hub I02 não usa as portas 5188 nem 5288.");
  }
  return port;
};

export const gestaoI02HubOrigin = (port = gestaoI02HubPort()): string =>
  `http://${GESTAO_I02_HUB_HOST}:${port}`;
