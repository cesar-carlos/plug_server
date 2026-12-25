/** Closed H03 grant actions. `decidir` is never granted to a Bearer proof. */

export const H03_GRANT_ACTIONS = [
  "consultar",
  "primeiro_pedido_selecionados",
  "primeiro_pedido_novo_id",
  "reenviar",
  "reabrir",
  "preparar_decisao",
  "consultar_clientes",
  "consultar_vinculos",
] as const;

export type H03GrantAction = (typeof H03_GRANT_ACTIONS)[number];

export const H03_GRANT_ACTION_SET: ReadonlySet<string> = new Set(H03_GRANT_ACTIONS);

export const allowsNewAgentIds = (actions: readonly string[]): boolean =>
  actions.includes("primeiro_pedido_novo_id");

export const normalizeGrantActions = (actions: readonly string[]): readonly H03GrantAction[] => {
  const unique = new Set<H03GrantAction>();
  for (const action of actions) {
    if (H03_GRANT_ACTION_SET.has(action)) {
      unique.add(action as H03GrantAction);
    }
  }
  return H03_GRANT_ACTIONS.filter((action) => unique.has(action));
};
