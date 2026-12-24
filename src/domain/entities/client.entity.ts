export type ClientStatus = "pending" | "active" | "rejected" | "blocked";

export interface ClientProps {
  readonly id: string;
  readonly userId: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly name: string;
  readonly lastName: string;
  readonly mobile?: string;
  readonly thumbnailUrl?: string;
  readonly credentialsUpdatedAt: Date;
  readonly status: ClientStatus;
  readonly authorityVersion?: number;
  readonly blockedFromStatus?: ClientStatus;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export class Client {
  readonly id: string;
  readonly userId: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly name: string;
  readonly lastName: string;
  readonly mobile?: string;
  readonly thumbnailUrl?: string;
  readonly credentialsUpdatedAt: Date;
  readonly status: ClientStatus;
  readonly authorityVersion: number;
  readonly blockedFromStatus?: ClientStatus;
  readonly createdAt: Date;
  readonly updatedAt: Date;

  constructor(props: ClientProps) {
    this.id = props.id;
    this.userId = props.userId;
    this.email = props.email;
    this.passwordHash = props.passwordHash;
    this.name = props.name;
    this.lastName = props.lastName;
    if (props.mobile !== undefined) {
      this.mobile = props.mobile;
    }
    if (props.thumbnailUrl !== undefined) {
      this.thumbnailUrl = props.thumbnailUrl;
    }
    this.credentialsUpdatedAt = props.credentialsUpdatedAt;
    this.status = props.status;
    this.authorityVersion = props.authorityVersion ?? 1;
    if (props.blockedFromStatus !== undefined) {
      this.blockedFromStatus = props.blockedFromStatus;
    }
    this.createdAt = props.createdAt;
    this.updatedAt = props.updatedAt;
  }

  static create(
    props: Omit<
      ClientProps,
      "id" | "status" | "createdAt" | "updatedAt" | "credentialsUpdatedAt" | "authorityVersion"
    > & {
      id?: string;
      status?: ClientStatus;
      createdAt?: Date;
      updatedAt?: Date;
      credentialsUpdatedAt?: Date;
      authorityVersion?: number;
      blockedFromStatus?: ClientStatus;
    },
  ): Client {
    const now = new Date();
    return new Client({
      id: props.id ?? crypto.randomUUID(),
      userId: props.userId,
      email: props.email,
      passwordHash: props.passwordHash,
      name: props.name,
      lastName: props.lastName,
      ...(props.mobile !== undefined ? { mobile: props.mobile } : {}),
      ...(props.thumbnailUrl !== undefined ? { thumbnailUrl: props.thumbnailUrl } : {}),
      credentialsUpdatedAt: props.credentialsUpdatedAt ?? now,
      status: props.status ?? "pending",
      authorityVersion: props.authorityVersion ?? 1,
      createdAt: props.createdAt ?? now,
      updatedAt: props.updatedAt ?? now,
      ...(props.blockedFromStatus !== undefined
        ? { blockedFromStatus: props.blockedFromStatus }
        : {}),
    });
  }

  toProps(): ClientProps {
    return {
      id: this.id,
      userId: this.userId,
      email: this.email,
      passwordHash: this.passwordHash,
      name: this.name,
      lastName: this.lastName,
      credentialsUpdatedAt: this.credentialsUpdatedAt,
      status: this.status,
      authorityVersion: this.authorityVersion,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      ...(this.mobile !== undefined ? { mobile: this.mobile } : {}),
      ...(this.thumbnailUrl !== undefined ? { thumbnailUrl: this.thumbnailUrl } : {}),
      ...(this.blockedFromStatus !== undefined
        ? { blockedFromStatus: this.blockedFromStatus }
        : {}),
    };
  }

  withPasswordHash(passwordHash: string): Client {
    return new Client({
      ...this.toProps(),
      passwordHash,
      updatedAt: new Date(),
    });
  }

  withStatus(
    status: ClientStatus,
    options?: {
      readonly updatedAt?: Date;
      readonly credentialsUpdatedAt?: Date;
      readonly authorityVersion?: number;
      readonly blockedFromStatus?: ClientStatus | null;
    },
  ): Client {
    const base = this.toProps();
    const blockedFromStatus =
      options && "blockedFromStatus" in options
        ? (options.blockedFromStatus ?? undefined)
        : base.blockedFromStatus;
    const { blockedFromStatus: _ignored, ...rest } = base;
    return new Client({
      ...rest,
      status,
      credentialsUpdatedAt: options?.credentialsUpdatedAt ?? this.credentialsUpdatedAt,
      authorityVersion: options?.authorityVersion ?? this.authorityVersion,
      updatedAt: options?.updatedAt ?? new Date(),
      ...(blockedFromStatus !== undefined ? { blockedFromStatus } : {}),
    });
  }
}
