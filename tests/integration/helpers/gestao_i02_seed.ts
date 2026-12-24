import type { Express } from "express";

import { registerApprovedClientSession, registerOwnerSession } from "./client_sessions";
import { seedAgent, seedAgentBinding } from "./seed_agent";
import { GESTAO_Q01_NAMES, GESTAO_Q01_PASSWORD } from "./gestao_q01_identities";

export interface GestaoI02SeededScenario {
  readonly agentOwner: { userId: string; accessToken: string; email: string };
  readonly cadastroManager: { userId: string; email: string };
  readonly matriz: { clientId: string; accessToken: string; email: string };
  readonly filialSul: { clientId: string; accessToken: string; email: string };
  readonly vendasOwnedId: string;
  readonly tetoAgentId: string;
  readonly password: string;
}

const unique = (): string => `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

/**
 * Active Q01 accounts only. Does not PATCH client status (revision store is
 * undefined in this isolated child) and does not seed pending/blocked — F01.
 */
export const seedGestaoI02Scenario = async (
  httpTarget: Express,
): Promise<GestaoI02SeededScenario> => {
  const suffix = unique();
  const cadastroManager = await registerOwnerSession(httpTarget, {
    suffix,
    emailPrefix: "i02-gestor-cadastro",
    password: GESTAO_Q01_PASSWORD,
  });
  const agentOwner = await registerOwnerSession(httpTarget, {
    suffix,
    emailPrefix: "i02-dono-agente",
    password: GESTAO_Q01_PASSWORD,
  });
  const matriz = await registerApprovedClientSession(httpTarget, cadastroManager.email, {
    suffix,
    emailPrefix: "i02-matriz",
    password: GESTAO_Q01_PASSWORD,
    name: GESTAO_Q01_NAMES.matriz,
    lastName: "I02",
  });
  const filialSul = await registerApprovedClientSession(httpTarget, cadastroManager.email, {
    suffix,
    emailPrefix: "i02-filial-sul",
    password: GESTAO_Q01_PASSWORD,
    name: GESTAO_Q01_NAMES.filialSul,
    lastName: "I02",
  });
  const vendasOwned = await seedAgent({
    name: GESTAO_Q01_NAMES.vendas,
    cnpjCpf: `i02-vendas-owned-${suffix}`,
  });
  const tetoAgent = await seedAgent({
    name: `${GESTAO_Q01_NAMES.vendas} teto`,
    cnpjCpf: `i02-vendas-teto-${suffix}`,
  });
  await seedAgentBinding(agentOwner.userId, vendasOwned.agentId);
  await seedAgentBinding(agentOwner.userId, tetoAgent.agentId);
  return {
    password: GESTAO_Q01_PASSWORD,
    agentOwner: {
      userId: agentOwner.userId,
      accessToken: agentOwner.accessToken,
      email: agentOwner.email,
    },
    cadastroManager: {
      userId: cadastroManager.userId,
      email: cadastroManager.email,
    },
    matriz: { clientId: matriz.clientId, accessToken: matriz.accessToken, email: matriz.email },
    filialSul: {
      clientId: filialSul.clientId,
      accessToken: filialSul.accessToken,
      email: filialSul.email,
    },
    vendasOwnedId: vendasOwned.agentId,
    tetoAgentId: tetoAgent.agentId,
  };
};
