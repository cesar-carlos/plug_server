import type { ManagementPrincipalType } from "./account_status_revision.entity";

export type ManagementGrantProfile = "client" | "owner" | "admin";

export interface GrantIssueContext {
  readonly attemptId: string;
  readonly contentHash: string;
  readonly credentialsUpdatedAt: number;
  readonly bindingRevision: number;
}
export interface ManagementGrantProps {
  readonly id: string;
  readonly principalType: ManagementPrincipalType;
  readonly userId?: string;
  readonly clientId?: string;
  readonly profile: ManagementGrantProfile;
  readonly origin: string;
  readonly issue?: GrantIssueContext;
  readonly proofHash: string;
  readonly actions: readonly string[];
  readonly agentIds: readonly string[] | null;
  readonly personaId: string | null;
  readonly authorityVersionAtIssue: number;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
}

export class ManagementGrant {
  readonly id: string;
  readonly principalType: ManagementPrincipalType;
  readonly userId?: string;
  readonly clientId?: string;
  readonly profile: ManagementGrantProfile;
  readonly origin: string;
  readonly issue?: GrantIssueContext;
  readonly proofHash: string;
  readonly actions: readonly string[];
  readonly agentIds: readonly string[] | null;
  readonly personaId: string | null;
  readonly authorityVersionAtIssue: number;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;

  constructor(props: ManagementGrantProps) {
    this.id = props.id;
    this.principalType = props.principalType;
    if (props.userId !== undefined) {
      this.userId = props.userId;
    }
    if (props.clientId !== undefined) {
      this.clientId = props.clientId;
    }
    this.profile = props.profile;
    this.origin = props.origin;
    if (props.issue) this.issue = props.issue;
    this.proofHash = props.proofHash;
    this.actions = props.actions;
    this.agentIds = props.agentIds;
    this.personaId = props.personaId;
    this.authorityVersionAtIssue = props.authorityVersionAtIssue;
    this.expiresAt = props.expiresAt;
    this.revokedAt = props.revokedAt;
    this.createdAt = props.createdAt;
  }

  isRevoked(at: Date = new Date()): boolean {
    if (this.revokedAt !== null) {
      return true;
    }
    return this.expiresAt.getTime() <= at.getTime();
  }
}

export interface ManagementNotificationIntentProps {
  readonly id: string;
  readonly transitionKey: string;
  readonly requestId?: string;
  readonly roundId?: string;
  readonly fromStatus?: string;
  readonly toStatus: string;
  readonly createdAt: Date;
  readonly expiresAt?: Date;
}

export class ManagementNotificationIntent {
  readonly id: string;
  readonly transitionKey: string;
  readonly requestId?: string;
  readonly roundId?: string;
  readonly fromStatus?: string;
  readonly toStatus: string;
  readonly createdAt: Date;
  readonly expiresAt?: Date;

  constructor(props: ManagementNotificationIntentProps) {
    this.id = props.id;
    this.transitionKey = props.transitionKey;
    if (props.requestId !== undefined) {
      this.requestId = props.requestId;
    }
    if (props.roundId !== undefined) {
      this.roundId = props.roundId;
    }
    if (props.fromStatus !== undefined) {
      this.fromStatus = props.fromStatus;
    }
    this.toStatus = props.toStatus;
    this.createdAt = props.createdAt;
    if (props.expiresAt !== undefined) {
      this.expiresAt = props.expiresAt;
    }
  }
}

export const managementTransitionKey = (
  requestId: string,
  roundId: string,
  fromStatus: string,
  toStatus: string,
): string => `${requestId}:${roundId}:${fromStatus}:${toStatus}`;
