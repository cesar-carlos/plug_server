import { prismaClient as db } from "../../src/infrastructure/database/prisma/client";

/** Extra, distinct publications under a synthetic credential in the isolated datasets database. */
export async function addDatasetGrants(
  scope: { agentId: string; ownerId: string; clientId: string; credentialId: string },
  count: number,
): Promise<void> {
  const { agentId, ownerId, clientId, credentialId } = scope;
  const ids = Array.from({ length: count }, (_, i) => "extra_" + i);
  await db.$transaction([
    db.dataset.createMany({
      data: ids.map((id) => ({
        agentId,
        ownerId,
        id,
        template: "vendas-v1",
        database: "fixture",
        dialect: "sybase",
        identityHash: "a".repeat(64),
        enabled: true,
      })),
    }),
    db.datasetPublication.createMany({
      data: ids.map((datasetId) => ({ agentId, datasetId, channel: "mcp" })),
    }),
    db.datasetGrant.createMany({
      data: ids.map((datasetId) => ({
        agentId,
        clientId,
        datasetId,
        credentialId,
        company: 1,
        branch: 3,
      })),
    }),
  ]);
}
