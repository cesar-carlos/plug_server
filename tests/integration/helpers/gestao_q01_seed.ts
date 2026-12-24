import request from "supertest";

import { registerApprovedClientSession, registerOwnerSession } from "./client_sessions";
import { seedAdminUser, seedAgent, seedAgentBinding } from "./seed_agent";
import { GESTAO_Q01_NAMES, GESTAO_Q01_PASSWORD } from "./gestao_q01_identities";

export interface GestaoQ01SeededScenario {
  readonly cadastroManager: { userId: string; accessToken: string; email: string };
  readonly agentOwner: { userId: string; accessToken: string; email: string };
  readonly foreignOwner: { userId: string; accessToken: string; email: string };
  readonly admin: { accessToken: string; email: string };
  readonly matriz: { clientId: string; accessToken: string; email: string };
  readonly filialSul: { clientId: string; accessToken: string; email: string };
  readonly filialNorte: { clientId: string; accessToken: string; email: string };
  readonly pendingClient: { clientId: string; email: string };
  readonly blockedClient: { clientId: string; accessToken: string; email: string };
  readonly vendasOwnedId: string;
  readonly vendasForeignId: string;
  readonly vendasOfflineId: string;
}

const unique = (): string => `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

/**
 * Seeds the Q01 first-delivery graph against the in-process hub used by
 * client_agents.integration.test.ts. E-mails are unique per run; names stay
 * Matriz / Filial Sul / Filial Norte / Vendas.
 */
export const seedGestaoQ01Scenario = async (
  httpTarget: Parameters<typeof request>[0],
): Promise<GestaoQ01SeededScenario> => {
  const suffix = unique();

  const cadastroManager = await registerOwnerSession(httpTarget, {
    suffix,
    emailPrefix: "q01-gestor-cadastro",
    password: GESTAO_Q01_PASSWORD,
  });
  const agentOwner = await registerOwnerSession(httpTarget, {
    suffix,
    emailPrefix: "q01-dono-agente",
    password: GESTAO_Q01_PASSWORD,
  });
  const foreignOwner = await registerOwnerSession(httpTarget, {
    suffix,
    emailPrefix: "q01-dono-alheio",
    password: GESTAO_Q01_PASSWORD,
  });
  const adminEmail = `q01-admin-${suffix}@test.com`;
  const admin = await seedAdminUser(httpTarget, {
    email: adminEmail,
    password: GESTAO_Q01_PASSWORD,
  });

  const matriz = await registerApprovedClientSession(httpTarget, cadastroManager.email, {
    suffix,
    emailPrefix: "q01-matriz",
    password: GESTAO_Q01_PASSWORD,
    name: GESTAO_Q01_NAMES.matriz,
    lastName: "Q01",
  });
  const filialSul = await registerApprovedClientSession(httpTarget, cadastroManager.email, {
    suffix,
    emailPrefix: "q01-filial-sul",
    password: GESTAO_Q01_PASSWORD,
    name: GESTAO_Q01_NAMES.filialSul,
    lastName: "Q01",
  });
  const filialNorte = await registerApprovedClientSession(httpTarget, cadastroManager.email, {
    suffix,
    emailPrefix: "q01-filial-norte",
    password: GESTAO_Q01_PASSWORD,
    name: GESTAO_Q01_NAMES.filialNorte,
    lastName: "Q01",
  });

  const pendingEmail = `q01-filial-sul-pendente-${suffix}@test.com`;
  const pendingRegister = await request(httpTarget).post("/api/v1/client-auth/register").send({
    ownerEmail: cadastroManager.email,
    email: pendingEmail,
    password: GESTAO_Q01_PASSWORD,
    name: GESTAO_Q01_NAMES.filialSul,
    lastName: "Pendente",
  });
  if (pendingRegister.status !== 201) {
    throw new Error(`pending client register failed: ${pendingRegister.status}`);
  }

  const blocked = await registerApprovedClientSession(httpTarget, cadastroManager.email, {
    suffix,
    emailPrefix: "q01-filial-norte-bloqueado",
    password: GESTAO_Q01_PASSWORD,
    name: GESTAO_Q01_NAMES.filialNorte,
    lastName: "Bloqueado",
  });
  const block = await request(httpTarget)
    .patch(`/api/v1/me/clients/${blocked.clientId}/status`)
    .set("Authorization", `Bearer ${cadastroManager.accessToken}`)
    .send({ status: "blocked" });
  if (block.status !== 200) {
    throw new Error(`block client failed: ${block.status} ${block.text}`);
  }

  const vendasOwned = await seedAgent({
    name: GESTAO_Q01_NAMES.vendas,
    cnpjCpf: `q01-vendas-owned-${suffix}`,
  });
  const vendasForeign = await seedAgent({
    name: GESTAO_Q01_NAMES.vendas,
    cnpjCpf: `q01-vendas-foreign-${suffix}`,
  });
  const vendasOffline = await seedAgent({
    name: GESTAO_Q01_NAMES.vendas,
    cnpjCpf: `q01-vendas-offline-${suffix}`,
    status: "inactive",
  });
  await seedAgentBinding(agentOwner.userId, vendasOwned.agentId);
  await seedAgentBinding(foreignOwner.userId, vendasForeign.agentId);
  await seedAgentBinding(agentOwner.userId, vendasOffline.agentId);

  return {
    cadastroManager: {
      userId: cadastroManager.userId,
      accessToken: cadastroManager.accessToken,
      email: cadastroManager.email,
    },
    agentOwner: {
      userId: agentOwner.userId,
      accessToken: agentOwner.accessToken,
      email: agentOwner.email,
    },
    foreignOwner: {
      userId: foreignOwner.userId,
      accessToken: foreignOwner.accessToken,
      email: foreignOwner.email,
    },
    admin: { accessToken: admin.accessToken, email: adminEmail },
    matriz: { clientId: matriz.clientId, accessToken: matriz.accessToken, email: matriz.email },
    filialSul: {
      clientId: filialSul.clientId,
      accessToken: filialSul.accessToken,
      email: filialSul.email,
    },
    filialNorte: {
      clientId: filialNorte.clientId,
      accessToken: filialNorte.accessToken,
      email: filialNorte.email,
    },
    pendingClient: {
      clientId: pendingRegister.body.client.id as string,
      email: pendingEmail,
    },
    blockedClient: {
      clientId: blocked.clientId,
      accessToken: blocked.accessToken,
      email: blocked.email,
    },
    vendasOwnedId: vendasOwned.agentId,
    vendasForeignId: vendasForeign.agentId,
    vendasOfflineId: vendasOffline.agentId,
  };
};
