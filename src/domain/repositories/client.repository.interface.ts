import type { Client, ClientStatus } from "../entities/client.entity";

/**
 * Minimal projection used by socket/handshake-time `is the client still active?`
 * checks. Avoids loading `password_hash`, profile, and address columns.
 */
export interface ClientActiveSnapshot {
  readonly id: string;
  readonly status: ClientStatus;
  readonly credentialsUpdatedAt: Date;
  readonly authorityVersion: number;
}

export interface ManagedClientListFilter {
  readonly status?: ClientStatus;
  readonly search?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface ManagedClientListPage {
  readonly items: Client[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface OwnerClientPage {
  readonly offset: number;
  readonly limit: number;
  readonly clientId?: string;
  readonly agentId?: string;
}
export interface OwnerClientRow {
  readonly clientId: string;
  readonly status: ClientStatus;
  readonly version: string;
  readonly agentId?: string;
}
export interface IClientRepository {
  listOwnerRows?(userId: string, page: OwnerClientPage): Promise<OwnerClientRow[]>;
  updateStatusIfCurrent?(client: Client, previous: Client): Promise<boolean>;
  findById(id: string): Promise<Client | null>;
  /** Batch load clients by id (de-duplicated). Order is not guaranteed; missing ids are omitted. */
  findByIds(ids: readonly string[]): Promise<Client[]>;
  findByEmail(email: string): Promise<Client | null>;
  listByUserId(userId: string): Promise<Client[]>;
  listByUserIdPage(
    userId: string,
    filter?: ManagedClientListFilter,
  ): Promise<ManagedClientListPage>;
  /** Active client IDs among `ids`, preserving the input order after de-duplication. */
  findActiveIdsByIds(ids: readonly string[]): Promise<string[]>;
  /** Lightweight projection for hot-path active-account checks (auth handshake, consumer guard). */
  findActiveSnapshotById(id: string): Promise<ClientActiveSnapshot | null>;
  save(client: Client): Promise<void>;
  deleteById(id: string): Promise<void>;
}
