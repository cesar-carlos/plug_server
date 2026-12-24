import type { ManagementPrincipalType } from "./account_status_revision.entity";

export interface ManagementAttemptProps {
  readonly id: string;
  readonly principalType: ManagementPrincipalType;
  readonly userId?: string;
  readonly clientId?: string;
  readonly action: string;
  readonly targetType: string;
  readonly targetId?: string;
  readonly requestId?: string;
  readonly expectedRevision?: number;
  readonly contentHash: string;
  readonly status: string;
  readonly createdAt: Date;
  readonly expiresAt?: Date;
}

export class ManagementAttempt {
  readonly id: string;
  readonly principalType: ManagementPrincipalType;
  readonly userId?: string;
  readonly clientId?: string;
  readonly action: string;
  readonly targetType: string;
  readonly targetId?: string;
  readonly requestId?: string;
  readonly expectedRevision?: number;
  readonly contentHash: string;
  readonly status: string;
  readonly createdAt: Date;
  readonly expiresAt?: Date;

  constructor(props: ManagementAttemptProps) {
    this.id = props.id;
    this.principalType = props.principalType;
    if (props.userId !== undefined) {
      this.userId = props.userId;
    }
    if (props.clientId !== undefined) {
      this.clientId = props.clientId;
    }
    this.action = props.action;
    this.targetType = props.targetType;
    if (props.targetId !== undefined) {
      this.targetId = props.targetId;
    }
    if (props.requestId !== undefined) {
      this.requestId = props.requestId;
    }
    if (props.expectedRevision !== undefined) {
      this.expectedRevision = props.expectedRevision;
    }
    this.contentHash = props.contentHash;
    this.status = props.status;
    this.createdAt = props.createdAt;
    if (props.expiresAt !== undefined) {
      this.expiresAt = props.expiresAt;
    }
  }
}
