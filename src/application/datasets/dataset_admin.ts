import { randomBytes, createHash } from "node:crypto";
import type { DirectoryActor } from "../../domain/ports/admin_directory.port";
import type {
  CredentialChange,
  DatasetRepository,
  DatasetChange,
  DatasetState,
} from "../../domain/ports/dataset.port";
const lifetime = 30 * 86400_000;
export function keyHash(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}
export class DatasetAdmin {
  constructor(private readonly repository: DatasetRepository) {}

  state(actor: DirectoryActor, agentId: string, datasetId: string): Promise<DatasetState> {
    return this.repository.state(actor, agentId, datasetId);
  }
  change(actor: DirectoryActor, input: DatasetChange): Promise<DatasetState> {
    return this.repository.change(actor, input);
  }
  async credential(
    actor: DirectoryActor,
    input: CredentialChange,
  ): Promise<{ credentialId: string; credential?: string; expiresAt?: Date }> {
    if (input.kind === "withdraw")
      return { credentialId: await this.repository.credential(actor, input) };
    const credential = "bi_" + randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + lifetime);
    const credentialId = await this.repository.credential(actor, input, {
      hash: keyHash(credential),
      expiresAt,
    });
    return { credentialId, credential, expiresAt };
  }
}
