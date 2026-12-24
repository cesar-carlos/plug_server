/**
 * Q01 identities shared with the MCP harness. Display names collide on
 * purpose; IDs and e-mails stay distinct. Never use operational accounts.
 */
export const GESTAO_Q01_PORTS = {
  hubReplicaA: 5381,
  hubReplicaB: 5382,
} as const;

export const GESTAO_Q01_PASSWORD = "fixture-q01-Password1";

export const GESTAO_Q01_AGENT_IDS = {
  vendasOwned: "e1111111-1111-4111-8111-111111111301",
  vendasForeign: "e1111111-1111-4111-8111-111111111302",
  vendasOffline: "e1111111-1111-4111-8111-111111111303",
} as const;

export const GESTAO_Q01_NAMES = {
  matriz: "Matriz",
  filialSul: "Filial Sul",
  filialNorte: "Filial Norte",
  vendas: "Vendas",
} as const;
