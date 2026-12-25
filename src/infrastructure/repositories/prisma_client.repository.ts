import type {
  IManagedClientQueryPort,
  ManagedClientSnapshot,
  ManagedClientSnapshotPage,
} from "../../domain/ports/managed_client_query.port";
import { managedClientSelect, toManagedClientSnapshot } from "./managed_client_projection";
import {
  Prisma,
  type Client as PrismaClientModel,
  type ClientStatus as PrismaClientStatus,
} from "@prisma/client";

import { Client, type ClientStatus } from "../../domain/entities/client.entity";
import type {
  ClientActiveSnapshot,
  OwnerClientPage,
  OwnerClientRow,
  IClientRepository,
  ManagedClientListFilter,
  ManagedClientListPage,
} from "../../domain/repositories/client.repository.interface";
import { conflict } from "../../shared/errors/http_errors";
import { getPrismaPool, prismaClient } from "../database/prisma/client";

export class PrismaClientRepository implements IClientRepository, IManagedClientQueryPort {
  async findById(id: string): Promise<Client | null> {
    const client = await prismaClient.client.findUnique({ where: { id } });
    return client ? this.toDomain(client) : null;
  }

  async findByIds(ids: readonly string[]): Promise<Client[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) {
      return [];
    }
    const rows = await prismaClient.client.findMany({ where: { id: { in: unique } } });
    return rows.map((row) => this.toDomain(row));
  }

  /**
   * Hot-path projection: only the columns the active-account check needs.
   * Avoids fetching `password_hash`, profile/address blobs, and timestamps for
   * every socket event.
   */
  async findActiveSnapshotById(id: string): Promise<ClientActiveSnapshot | null> {
    const pool = await getPrismaPool();
    const result = await pool.query<ClientActiveSnapshot>(
      `SELECT id, status, authority_version AS "authorityVersion",
              credentials_updated_at AT TIME ZONE 'UTC' AS "credentialsUpdatedAt"
         FROM public.clients WHERE id = $1`,
      [id],
    );
    return result.rows[0] ?? null;
  }

  async findByEmail(email: string): Promise<Client | null> {
    const normalized = email.trim();
    if (normalized === "") {
      return null;
    }

    const client = await prismaClient.client.findUnique({
      where: { email: normalized },
    });
    return client ? this.toDomain(client) : null;
  }

  async listByUserId(userId: string): Promise<Client[]> {
    const clients = await prismaClient.client.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
    });
    return clients.map((item) => this.toDomain(item));
  }

  async listByUserIdPage(
    userId: string,
    filter?: ManagedClientListFilter,
  ): Promise<ManagedClientListPage> {
    const { page, pageSize, where } = this.pageQuery(userId, filter);
    const [clients, total] = await Promise.all([
      prismaClient.client.findMany({
        where,
        orderBy: { createdAt: "asc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prismaClient.client.count({ where }),
    ]);

    return {
      items: clients.map((item) => this.toDomain(item)),
      total,
      page,
      pageSize,
    };
  }

  async findManagedClient(id: string): Promise<ManagedClientSnapshot | null> {
    const row = await prismaClient.client.findUnique({
      where: { id },
      select: managedClientSelect,
    });
    return row === null ? null : toManagedClientSnapshot(row);
  }

  async listManagedClients(
    userId: string,
    filter?: ManagedClientListFilter,
  ): Promise<ManagedClientSnapshotPage> {
    const { page, pageSize, where } = this.pageQuery(userId, filter);
    const [rows, total] = await Promise.all([
      prismaClient.client.findMany({
        where,
        orderBy: { createdAt: "asc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: managedClientSelect,
      }),
      prismaClient.client.count({ where }),
    ]);
    return { items: rows.map(toManagedClientSnapshot), total, page, pageSize };
  }

  private pageQuery(
    userId: string,
    filter?: ManagedClientListFilter,
  ): { page: number; pageSize: number; where: Prisma.ClientWhereInput } {
    const page = Math.max(1, filter?.page ?? 1);
    const pageSize = Math.max(1, Math.min(100, filter?.pageSize ?? 20));
    const trimmedSearch = filter?.search?.trim();
    const where: Prisma.ClientWhereInput = {
      userId,
      ...(filter?.status !== undefined ? { status: filter.status } : {}),
      ...(trimmedSearch !== undefined && trimmedSearch !== ""
        ? {
            OR: [
              { email: { contains: trimmedSearch, mode: "insensitive" as const } },
              { name: { contains: trimmedSearch, mode: "insensitive" as const } },
              { lastName: { contains: trimmedSearch, mode: "insensitive" as const } },
            ],
          }
        : {}),
    };

    return { page, pageSize, where };
  }

  async findActiveIdsByIds(ids: readonly string[]): Promise<string[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) {
      return [];
    }
    const rows = await prismaClient.client.findMany({
      where: { id: { in: unique }, status: "active" },
      select: { id: true },
    });
    const active = new Set(rows.map((row) => row.id));
    return unique.filter((id) => active.has(id));
  }

  async listOwnerRows(userId: string, page: OwnerClientPage): Promise<OwnerClientRow[]> {
    const paging = { skip: page.offset, take: page.limit };
    if (page.agentId) {
      const rows = await prismaClient.clientAgentAccess.findMany({
        where: { agentId: page.agentId, ...(page.clientId ? { clientId: page.clientId } : {}) },
        select: {
          clientId: true,
          agentId: true,
          approvedAt: true,
          client: { select: { status: true } },
        },
        orderBy: { clientId: "asc" },
        ...paging,
      });
      return rows.map((row) => ({
        clientId: row.clientId,
        agentId: row.agentId,
        status: row.client.status,
        version: row.approvedAt.toISOString(),
      }));
    }
    const rows = await prismaClient.client.findMany({
      where: { userId, ...(page.clientId ? { id: page.clientId } : {}) },
      select: { id: true, status: true, authorityVersion: true, updatedAt: true },
      orderBy: { id: "asc" },
      ...paging,
    });
    return rows.map((row) => ({
      clientId: row.id,
      status: row.status,
      version: String(row.authorityVersion) + "." + row.updatedAt.getTime(),
    }));
  }

  async updateStatusIfCurrent(client: Client, previous: Client): Promise<boolean> {
    const result = await prismaClient.client.updateMany({
      where: {
        id: previous.id,
        userId: previous.userId,
        status: previous.status,
        authorityVersion: previous.authorityVersion,
        updatedAt: previous.updatedAt,
      },
      data: {
        status: client.status,
        authorityVersion: client.authorityVersion,
        blockedFromStatus: client.blockedFromStatus ?? null,
        updatedAt: client.updatedAt,
        credentialsUpdatedAt: client.credentialsUpdatedAt,
      },
    });
    return result.count === 1;
  }

  async save(client: Client): Promise<void> {
    try {
      await prismaClient.client.upsert({
        where: { id: client.id },
        create: {
          id: client.id,
          userId: client.userId,
          email: client.email,
          passwordHash: client.passwordHash,
          name: client.name,
          lastName: client.lastName,
          mobile: client.mobile ?? null,
          thumbnailUrl: client.thumbnailUrl ?? null,
          credentialsUpdatedAt: client.credentialsUpdatedAt,
          status: client.status as PrismaClientStatus,
          authorityVersion: client.authorityVersion,
          blockedFromStatus: client.blockedFromStatus ?? null,
          createdAt: client.createdAt,
          updatedAt: client.updatedAt,
        },
        update: {
          userId: client.userId,
          email: client.email,
          passwordHash: client.passwordHash,
          name: client.name,
          lastName: client.lastName,
          mobile: client.mobile ?? null,
          thumbnailUrl: client.thumbnailUrl ?? null,
          credentialsUpdatedAt: client.credentialsUpdatedAt,
          status: client.status as PrismaClientStatus,
          authorityVersion: client.authorityVersion,
          blockedFromStatus: client.blockedFromStatus ?? null,
          updatedAt: client.updatedAt,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw conflict("Client email already in use");
      }
      throw error;
    }
  }

  async deleteById(id: string): Promise<void> {
    await prismaClient.client.deleteMany({ where: { id } });
  }

  private toDomain(client: PrismaClientModel): Client {
    return new Client({
      id: client.id,
      userId: client.userId,
      email: client.email,
      passwordHash: client.passwordHash,
      name: client.name,
      lastName: client.lastName,
      ...(client.mobile != null && client.mobile !== "" ? { mobile: client.mobile } : {}),
      ...(client.thumbnailUrl != null && client.thumbnailUrl !== ""
        ? { thumbnailUrl: client.thumbnailUrl }
        : {}),
      credentialsUpdatedAt: client.credentialsUpdatedAt,
      status: client.status as ClientStatus,
      authorityVersion: client.authorityVersion,
      createdAt: client.createdAt,
      updatedAt: client.updatedAt,
      ...(client.blockedFromStatus != null
        ? { blockedFromStatus: client.blockedFromStatus as ClientStatus }
        : {}),
    });
  }
}
