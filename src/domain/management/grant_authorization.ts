import { allowsNewAgentIds, normalizeGrantActions, type H03GrantAction } from "./grant_actions";

export interface GrantAgentScope {
  readonly actions: readonly string[];
  readonly agentIds: readonly string[] | null;
}

export interface GrantIntersectionInput extends GrantAgentScope {
  readonly clientId: string | null;
  readonly expiresAt: Date | null;
}

const uniqueIds = (ids: readonly string[]): readonly string[] => [...new Set(ids)];

export const grantAllowsAction = (input: {
  readonly grant: GrantAgentScope;
  readonly action: H03GrantAction;
  readonly agentId: string | null;
  readonly now: Date;
  readonly expiresAt: Date | null;
}): boolean => {
  if (input.expiresAt !== null && input.expiresAt.getTime() <= input.now.getTime()) {
    return false;
  }
  const actions = normalizeGrantActions(input.grant.actions);
  if (!actions.includes(input.action)) {
    return false;
  }
  if (input.agentId === null) {
    return input.action === "consultar" || input.action === "preparar_decisao";
  }
  const selected = input.grant.agentIds ?? [];
  if (selected.includes(input.agentId)) {
    return true;
  }
  return input.action === "primeiro_pedido_novo_id" && allowsNewAgentIds(actions);
};

export const grantAllowsAgentRequest = (input: {
  readonly grant: GrantAgentScope;
  readonly action: Exclude<H03GrantAction, "consultar" | "preparar_decisao">;
  readonly agentIds: readonly string[];
}): boolean => {
  const actions = normalizeGrantActions(input.grant.actions);
  if (!actions.includes(input.action) || input.agentIds.length === 0) {
    return false;
  }
  const selected = new Set(input.grant.agentIds ?? []);
  const allSelected = input.agentIds.every((id) => selected.has(id));
  const noneSelected = input.agentIds.every((id) => !selected.has(id));
  if (input.action === "primeiro_pedido_selecionados") {
    return allSelected;
  }
  if (input.action === "primeiro_pedido_novo_id") {
    return noneSelected && allowsNewAgentIds(actions);
  }
  return allSelected;
};

export const mixedAgentBatch = (input: {
  readonly selectedAgentIds: readonly string[] | null;
  readonly requestedAgentIds: readonly string[];
}): boolean => {
  const selected = new Set(input.selectedAgentIds ?? []);
  const hasSelected = input.requestedAgentIds.some((id) => selected.has(id));
  const hasNew = input.requestedAgentIds.some((id) => !selected.has(id));
  return hasSelected && hasNew;
};

export const permissionsContainedBy = (
  requested: GrantAgentScope,
  ceiling: GrantAgentScope,
): boolean => {
  const want = normalizeGrantActions(requested.actions);
  const allow = new Set(normalizeGrantActions(ceiling.actions));
  if (!want.every((action) => allow.has(action))) {
    return false;
  }
  if (allowsNewAgentIds(want) && !allowsNewAgentIds([...allow])) {
    return false;
  }
  const ceilingAgents = ceiling.agentIds ?? [];
  const requestedAgents = requested.agentIds ?? [];
  if (allowsNewAgentIds([...allow])) {
    return requestedAgents.every((id) => ceilingAgents.includes(id) || allowsNewAgentIds(want));
  }
  return requestedAgents.every((id) => ceilingAgents.includes(id));
};

export const intersectGrantScopes = (
  token: GrantIntersectionInput,
  consent: GrantIntersectionInput | null,
  now: Date,
): GrantIntersectionInput | null => {
  if (token.expiresAt !== null && token.expiresAt.getTime() <= now.getTime()) {
    return null;
  }
  if (consent === null) {
    return {
      clientId: token.clientId,
      actions: normalizeGrantActions(token.actions),
      agentIds: token.agentIds === null ? [] : uniqueIds(token.agentIds),
      expiresAt: token.expiresAt,
    };
  }
  if (consent.clientId !== token.clientId) {
    return null;
  }
  if (consent.expiresAt !== null && consent.expiresAt.getTime() <= now.getTime()) {
    return null;
  }
  const tokenActions = new Set(normalizeGrantActions(token.actions));
  const actions = normalizeGrantActions(consent.actions).filter((action) =>
    tokenActions.has(action),
  );
  if (actions.length === 0) {
    return null;
  }
  const tokenAgents = new Set(token.agentIds ?? []);
  const consentAgents = uniqueIds(consent.agentIds ?? []).filter((id) => tokenAgents.has(id));
  const expiresAt = minExpiry(token.expiresAt, consent.expiresAt);
  return {
    clientId: token.clientId,
    actions,
    agentIds: consentAgents,
    expiresAt,
  };
};

export const minExpiry = (left: Date | null, right: Date | null): Date | null => {
  if (left === null) {
    return right;
  }
  if (right === null) {
    return left;
  }
  return left.getTime() <= right.getTime() ? left : right;
};

export const filterItemsByGrantAgents = <T>(input: {
  readonly items: readonly T[];
  readonly agentIdOf: (item: T) => string;
  readonly grant: GrantAgentScope;
}): readonly T[] => {
  const allowed = new Set(input.grant.agentIds ?? []);
  return input.items.filter((item) => allowed.has(input.agentIdOf(item)));
};

export const paginateAfterFilter = <T>(input: {
  readonly items: readonly T[];
  readonly offset: number;
  readonly limit: number;
}): { readonly items: readonly T[]; readonly total: number } => {
  const limit = Math.max(1, Math.min(100, input.limit));
  const offset = Math.max(0, input.offset);
  return {
    items: input.items.slice(offset, offset + limit),
    total: input.items.length,
  };
};
