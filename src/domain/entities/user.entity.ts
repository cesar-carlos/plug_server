export type UserRole = "user" | "admin";

/** See `docs/user_status.md` for transitions and API behaviour. */
export type UserStatus = "pending" | "active" | "rejected" | "blocked";

export interface UserProps {
  readonly id: string;
  readonly email: string;
  /** E.164 Brazilian mobile, e.g. +5511987654321 */
  readonly celular?: string;
  readonly passwordHash: string;
  readonly credentialsUpdatedAt: Date;
  readonly role: UserRole;
  readonly status: UserStatus;
  readonly authorityVersion?: number;
  readonly blockedFromStatus?: UserStatus;
  readonly createdAt: Date;
}

export class User {
  readonly id: string;
  readonly email: string;
  readonly celular?: string;
  readonly passwordHash: string;
  readonly credentialsUpdatedAt: Date;
  readonly role: UserRole;
  readonly status: UserStatus;
  readonly authorityVersion: number;
  readonly blockedFromStatus?: UserStatus;
  readonly createdAt: Date;

  constructor(props: UserProps) {
    this.id = props.id;
    this.email = props.email;
    if (props.celular !== undefined) {
      this.celular = props.celular;
    }
    this.passwordHash = props.passwordHash;
    this.credentialsUpdatedAt = props.credentialsUpdatedAt;
    this.role = props.role;
    this.status = props.status;
    this.authorityVersion = props.authorityVersion ?? 1;
    if (props.blockedFromStatus !== undefined) {
      this.blockedFromStatus = props.blockedFromStatus;
    }
    this.createdAt = props.createdAt;
  }

  toProps(): UserProps {
    return {
      id: this.id,
      email: this.email,
      passwordHash: this.passwordHash,
      credentialsUpdatedAt: this.credentialsUpdatedAt,
      role: this.role,
      status: this.status,
      authorityVersion: this.authorityVersion,
      createdAt: this.createdAt,
      ...(this.celular !== undefined ? { celular: this.celular } : {}),
      ...(this.blockedFromStatus !== undefined
        ? { blockedFromStatus: this.blockedFromStatus }
        : {}),
    };
  }

  static copy(user: User, overrides: Partial<UserProps>): User {
    const base = user.toProps();
    const blockedFromStatus =
      "blockedFromStatus" in overrides
        ? (overrides.blockedFromStatus ?? undefined)
        : base.blockedFromStatus;
    const { blockedFromStatus: _ignored, ...restOverrides } = overrides;
    return new User({
      ...base,
      ...restOverrides,
      ...(blockedFromStatus !== undefined ? { blockedFromStatus } : {}),
    });
  }

  static create(
    props: Omit<
      UserProps,
      "id" | "createdAt" | "status" | "credentialsUpdatedAt" | "authorityVersion"
    > & {
      id?: string;
      createdAt?: Date;
      status?: UserStatus;
      credentialsUpdatedAt?: Date;
      authorityVersion?: number;
      blockedFromStatus?: UserStatus;
    },
  ): User {
    const now = new Date();
    return new User({
      id: props.id ?? crypto.randomUUID(),
      email: props.email,
      passwordHash: props.passwordHash,
      credentialsUpdatedAt: props.credentialsUpdatedAt ?? now,
      role: props.role,
      status: props.status ?? "pending",
      authorityVersion: props.authorityVersion ?? 1,
      createdAt: props.createdAt ?? now,
      ...(props.celular !== undefined ? { celular: props.celular } : {}),
      ...(props.blockedFromStatus !== undefined
        ? { blockedFromStatus: props.blockedFromStatus }
        : {}),
    });
  }

  withStatus(
    status: UserStatus,
    options?: {
      readonly createdAt?: Date;
      readonly credentialsUpdatedAt?: Date;
      readonly authorityVersion?: number;
      readonly blockedFromStatus?: UserStatus | null;
    },
  ): User {
    const base = this.toProps();
    const blockedFromStatus =
      options && "blockedFromStatus" in options
        ? (options.blockedFromStatus ?? undefined)
        : base.blockedFromStatus;
    const { blockedFromStatus: _ignored, ...rest } = base;
    return new User({
      ...rest,
      status,
      credentialsUpdatedAt: options?.credentialsUpdatedAt ?? this.credentialsUpdatedAt,
      createdAt: options?.createdAt ?? this.createdAt,
      authorityVersion: options?.authorityVersion ?? this.authorityVersion,
      ...(blockedFromStatus !== undefined ? { blockedFromStatus } : {}),
    });
  }
}
