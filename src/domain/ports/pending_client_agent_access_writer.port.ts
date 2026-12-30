import type { ClientAgentAccessRequest } from "../entities/client_agent_access_request.entity";
import type { ManagementAttempt } from "../entities/management_attempt.entity";
import type { ManagementNotificationIntent } from "../entities/management_grant.entity";
import type { ClientAgentAccessApprovalToken } from "../repositories/client_agent_access_approval_token.repository.interface";

export type PendingClientAgentAccessWriteItem = {
  readonly expectedOwnerId?: string;
  /** Guard first requests (null) and reviewed retries under the same pair lock. */
  readonly expectedPrior?: ClientAgentAccessRequest | null;
  readonly delegated?: {
    readonly prior: ClientAgentAccessRequest | null;
    readonly grantId: string;
    readonly ownerId: string;
  };
  readonly request: ClientAgentAccessRequest;
  readonly token: ClientAgentAccessApprovalToken;
  readonly attempt?: ManagementAttempt;
  readonly notificationIntent?: ManagementNotificationIntent;
};

export interface IPendingClientAgentAccessWriter {
  writePendingRequests(items: ReadonlyArray<PendingClientAgentAccessWriteItem>): Promise<void>;
}

export const matchesAccessSnapshot = (
  expected: ClientAgentAccessRequest | null,
  actual: Pick<ClientAgentAccessRequest, "id" | "revision" | "status" | "requestedAt"> | null,
): boolean =>
  expected === null
    ? actual === null
    : actual?.id === expected.id &&
      actual.revision === expected.revision &&
      actual.status === expected.status &&
      actual.requestedAt.getTime() === expected.requestedAt.getTime();
