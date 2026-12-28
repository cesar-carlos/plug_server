import { DatasetAdmin } from "../../application/datasets/dataset_admin";
import { DatasetReader, type DatasetBridge } from "../../application/datasets/dataset_reader";
import { assertDatasetCapabilities } from "../../application/datasets/dataset_capabilities";
import { PrismaDatasetRepository } from "../../infrastructure/repositories/prisma_dataset.repository";
import { agentRegistry } from "../../presentation/socket/hub/registries/agent_registry";
import { dispatchLocalDataset } from "../../presentation/socket/hub/relay/rpc_bridge";
import { env } from "../config/env";
import { serviceUnavailable } from "../errors/http_errors";

const store = new PrismaDatasetRepository();
const bridge: DatasetBridge = {
  token(grant) {
    const item = env.datasetTokens.get(
      grant.agentId + ":" + grant.clientId + ":" + grant.identityHash,
    );
    if (item?.ownerId === grant.ownerId && item.identityHash === grant.identityHash)
      return item.token;
    return undefined;
  },
  check(grant) {
    const live = agentRegistry.findByAgentId(grant.agentId);
    if (live?.userId !== grant.ownerId || !agentRegistry.getProtocolReadiness(grant.agentId).ready)
      throw serviceUnavailable("Dataset agent unavailable");
    assertDatasetCapabilities(agentRegistry.getCapabilitiesByAgentId(grant.agentId));
  },
  dispatch: dispatchLocalDataset,
};
const services = { admin: new DatasetAdmin(store), reader: new DatasetReader(store, bridge) };
export function datasets(): typeof services {
  if (env.persistenceMode !== "prisma" || !env.datasetTokens.size)
    throw serviceUnavailable("Datasets disabled");
  return services;
}
