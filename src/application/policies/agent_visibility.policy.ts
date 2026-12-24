type CurrentPrincipal = { readonly sub: string; readonly currentRole: string };

export type AgentListAuthorization = "personal" | "global";

export const isCurrentAdmin = (user: CurrentPrincipal): boolean => user.currentRole === "admin";

export const defaultAgentListAuthorization = (user: CurrentPrincipal): AgentListAuthorization =>
  isCurrentAdmin(user) ? "global" : "personal";

/**
 * H021–H023: personal listing vs Admin global. Non-admins cannot request global.
 * Omitted scope keeps the previous default (Admin = global, User = personal).
 */
export const resolveAgentListAuthorization = (
  user: CurrentPrincipal,
  requested: AgentListAuthorization | undefined,
): AgentListAuthorization | null => {
  if (requested === "global" && !isCurrentAdmin(user)) {
    return null;
  }
  if (requested === "personal") {
    return "personal";
  }
  if (requested === "global") {
    return "global";
  }
  return defaultAgentListAuthorization(user);
};

export const resolveVisibleAgentIds = async (
  user: CurrentPrincipal,
  listAgentIdsByUserId: (userId: string) => Promise<readonly string[]>,
  authorization: AgentListAuthorization = defaultAgentListAuthorization(user),
): Promise<readonly string[] | undefined> => {
  if (authorization === "global" && isCurrentAdmin(user)) {
    return undefined;
  }
  return listAgentIdsByUserId(user.sub);
};

export const canReadAgentByLink = async (
  user: CurrentPrincipal,
  agentId: string,
  isAgentLinkedToUser: (userId: string, agentId: string) => Promise<boolean>,
  authorization: AgentListAuthorization = defaultAgentListAuthorization(user),
): Promise<boolean> => {
  if (authorization === "global" && isCurrentAdmin(user)) {
    return true;
  }
  return isAgentLinkedToUser(user.sub, agentId);
};
