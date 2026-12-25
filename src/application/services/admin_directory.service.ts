import type {
  AdminDirectory,
  DirectoryActor,
  DirectoryQuery,
  DirectoryPage,
  RegistrationDecision,
  AgentChange,
} from "../../domain/ports/admin_directory.port";
import type { IEmailSender } from "../../domain/ports/email_sender.port";
import { serviceUnavailable } from "../../shared/errors/http_errors";
import { logger } from "../../shared/utils/logger";

import { revokeConsumerClientAccessSockets } from "./consumer_socket_control_sink";

const SOCKET_REVOCATION_BATCH = 16;

export class AdminDirectoryService {
  constructor(
    private readonly store: AdminDirectory | null,
    private readonly notifications: Pick<IEmailSender, "sendUserApproved" | "sendUserRejected">,
    private readonly invalidate: (agentId: string) => void,
  ) {}
  private directory(): AdminDirectory {
    if (!this.store) throw serviceUnavailable("Persistent administration unavailable");
    return this.store;
  }
  list(actor: DirectoryActor, query: DirectoryQuery): Promise<DirectoryPage> {
    return this.directory().list(actor, query);
  }
  async decide(actor: DirectoryActor, input: RegistrationDecision): Promise<void> {
    const account = await this.directory().decide(actor, input);
    try {
      if (input.decision === "approve") await this.notifications.sendUserApproved(account);
      else await this.notifications.sendUserRejected(account);
    } catch {
      logger.warn("admin_registration_notification_failed", { requestId: actor.requestId });
    }
  }
  async change(actor: DirectoryActor, input: AgentChange): Promise<void> {
    const revoked = await this.directory().change(actor, input);
    this.invalidate(input.agentId);
    // DB authorization is already revoked. Notify all consumers even if one replica fails.
    for (let i = 0; i < revoked.length; i += SOCKET_REVOCATION_BATCH) {
      const outcomes = await Promise.allSettled(
        revoked
          .slice(i, i + SOCKET_REVOCATION_BATCH)
          .map((clientId) =>
            revokeConsumerClientAccessSockets({
              agentId: input.agentId,
              clientId,
              reason: "client_access_revoked",
            }),
          ),
      );
      if (outcomes.some((outcome) => outcome.status === "rejected"))
        logger.warn("admin_transfer_consumer_notification_failed", { requestId: actor.requestId });
    }
  }
}
