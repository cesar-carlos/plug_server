export type AccountStatusRevisionReason = "block" | "reactivate" | "role_change";

export type ManagementPrincipalType = "user" | "client";

export interface AccountStatusRevisionProps {
  readonly id: string;
  readonly principalType: ManagementPrincipalType;
  readonly userId?: string;
  readonly clientId?: string;
  readonly fromStatus: string;
  readonly toStatus: string;
  readonly blockedFromStatus?: string;
  readonly authorityVersion: number;
  readonly actorUserId?: string;
  readonly reason: AccountStatusRevisionReason;
  readonly createdAt: Date;
}

export class AccountStatusRevision {
  readonly id: string;
  readonly principalType: ManagementPrincipalType;
  readonly userId?: string;
  readonly clientId?: string;
  readonly fromStatus: string;
  readonly toStatus: string;
  readonly blockedFromStatus?: string;
  readonly authorityVersion: number;
  readonly actorUserId?: string;
  readonly reason: AccountStatusRevisionReason;
  readonly createdAt: Date;

  constructor(props: AccountStatusRevisionProps) {
    this.id = props.id;
    this.principalType = props.principalType;
    if (props.userId !== undefined) {
      this.userId = props.userId;
    }
    if (props.clientId !== undefined) {
      this.clientId = props.clientId;
    }
    this.fromStatus = props.fromStatus;
    this.toStatus = props.toStatus;
    if (props.blockedFromStatus !== undefined) {
      this.blockedFromStatus = props.blockedFromStatus;
    }
    this.authorityVersion = props.authorityVersion;
    if (props.actorUserId !== undefined) {
      this.actorUserId = props.actorUserId;
    }
    this.reason = props.reason;
    this.createdAt = props.createdAt;
  }

  static create(
    props: Omit<AccountStatusRevisionProps, "id" | "createdAt"> & {
      readonly id?: string;
      readonly createdAt?: Date;
    },
  ): AccountStatusRevision {
    return new AccountStatusRevision({
      ...props,
      id: props.id ?? crypto.randomUUID(),
      createdAt: props.createdAt ?? new Date(),
    });
  }
}
