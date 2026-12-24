import { randomUUID } from "node:crypto";

import { ManagementAttempt } from "../../domain/entities/management_attempt.entity";
import {
  ManagementNotificationIntent,
  managementTransitionKey,
} from "../../domain/entities/management_grant.entity";
import type { ClientAgentAccessRequest } from "../../domain/entities/client_agent_access_request.entity";
import { managementContentHash } from "../../domain/management/access_cycle";

export const newAccessAttempt = (input: {
  readonly attemptId?: string;
  readonly principalType: "user" | "client";
  readonly userId?: string;
  readonly clientId?: string;
  readonly action: string;
  readonly agentId?: string;
  readonly requestId?: string;
  readonly expectedRevision?: number;
}): ManagementAttempt =>
  new ManagementAttempt({
    id: input.attemptId ?? randomUUID(),
    principalType: input.principalType,
    action: input.action,
    targetType: "agent",
    contentHash: managementContentHash({
      action: input.action,
      agentId: input.agentId ?? null,
      requestId: input.requestId ?? null,
      expectedRevision: input.expectedRevision ?? null,
    }),
    status: "pending",
    createdAt: new Date(),
    ...(input.userId !== undefined ? { userId: input.userId } : {}),
    ...(input.clientId !== undefined ? { clientId: input.clientId } : {}),
    ...(input.agentId !== undefined ? { targetId: input.agentId } : {}),
    ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
    ...(input.expectedRevision !== undefined ? { expectedRevision: input.expectedRevision } : {}),
  });

export const newAccessNotificationIntent = (
  request: ClientAgentAccessRequest,
  fromStatus: string,
  toStatus: string,
): ManagementNotificationIntent =>
  new ManagementNotificationIntent({
    id: randomUUID(),
    transitionKey: managementTransitionKey(request.id, request.roundId, fromStatus, toStatus),
    requestId: request.id,
    roundId: request.roundId,
    fromStatus,
    toStatus,
    createdAt: new Date(),
  });
