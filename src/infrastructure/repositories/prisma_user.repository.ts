import {
  Prisma,
  type User as PrismaUser,
  type UserStatus as PrismaUserStatus,
} from "@prisma/client";

import { User, type UserStatus } from "../../domain/entities/user.entity";
import type {
  IUserRepository,
  UserActiveSnapshot,
} from "../../domain/repositories/user.repository.interface";
import { conflict } from "../../shared/errors/http_errors";
import { getPrismaPool, prismaClient } from "../database/prisma/client";

// Only the SQL plan is reusable. Each execution takes a new PostgreSQL snapshot.
// Prisma stores TIMESTAMP(3) in UTC even when the Node process uses local time.
const userAuthoritySql = `SELECT id, status, role, authority_version AS "authorityVersion",
       credentials_updated_at AT TIME ZONE 'UTC' AS "credentialsUpdatedAt"
  FROM public.users WHERE id = $1`;
const userAuthorityPlan = "plug_server_user_authority_v1";
const unnamedPools = new WeakSet<Awaited<ReturnType<typeof getPrismaPool>>>();

export class PrismaUserRepository implements IUserRepository {
  async findById(id: string): Promise<User | null> {
    const user = await prismaClient.user.findUnique({
      where: { id },
    });

    if (!user) {
      return null;
    }

    return this.toDomain(user);
  }

  /**
   * Hot-path projection: only the columns the active-account check needs.
   * Avoids fetching `password_hash`, `email`, `celular`, etc. for every socket
   * event.
   */
  async findActiveSnapshotById(id: string): Promise<UserActiveSnapshot | null> {
    const pool = await getPrismaPool();
    const values = [id];
    if (!unnamedPools.has(pool)) {
      try {
        const result = await pool.query<UserActiveSnapshot>({
          name: userAuthorityPlan,
          text: userAuthoritySql,
          values,
        });
        return result.rows[0] ?? null;
      } catch (error: unknown) {
        // Transaction poolers can lose or collide with a named statement.
        // Retry only this read without a name. All other errors fail closed.
        if (!(
          error instanceof Error &&
          "code" in error &&
          (error.code === "26000" || error.code === "42P05")
        ))
          throw error;
        unnamedPools.add(pool);
      }
    }
    const fresh = await pool.query<UserActiveSnapshot>(userAuthoritySql, values);
    return fresh.rows[0] ?? null;
  }

  async findByIds(ids: readonly string[]): Promise<User[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) {
      return [];
    }
    const rows = await prismaClient.user.findMany({
      where: { id: { in: unique } },
    });
    return rows.map((row) => this.toDomain(row));
  }

  async findByEmail(email: string): Promise<User | null> {
    const normalized = email.trim();
    if (normalized === "") {
      return null;
    }

    const user = await prismaClient.user.findUnique({
      where: { email: normalized },
    });

    if (!user) {
      return null;
    }

    return this.toDomain(user);
  }

  async findByCelular(celular: string): Promise<User | null> {
    const user = await prismaClient.user.findUnique({
      where: { celular },
    });

    if (!user) {
      return null;
    }

    return this.toDomain(user);
  }

  async saveAuthorityChange(previous: User, next: User): Promise<boolean> {
    const result = await prismaClient.user.updateMany({
      where: {
        id: previous.id,
        status: previous.status,
        role: previous.role,
        authorityVersion: previous.authorityVersion,
      },
      data: {
        role: next.role,
        status: next.status,
        authorityVersion: next.authorityVersion,
        blockedFromStatus: next.blockedFromStatus ?? null,
      },
    });
    return result.count === 1;
  }
  async save(user: User): Promise<void> {
    try {
      await prismaClient.user.upsert({
        where: { id: user.id },
        create: {
          id: user.id,
          email: user.email,
          celular: user.celular ?? null,
          passwordHash: user.passwordHash,
          credentialsUpdatedAt: user.credentialsUpdatedAt,
          role: user.role,
          status: user.status as PrismaUserStatus,
          authorityVersion: user.authorityVersion,
          blockedFromStatus: user.blockedFromStatus ?? null,
          createdAt: user.createdAt,
        },
        update: {
          email: user.email,
          celular: user.celular ?? null,
          passwordHash: user.passwordHash,
          credentialsUpdatedAt: user.credentialsUpdatedAt,
          role: user.role,
          status: user.status as PrismaUserStatus,
          authorityVersion: user.authorityVersion,
          blockedFromStatus: user.blockedFromStatus ?? null,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const target = error.meta?.target;
        const fields = Array.isArray(target) ? target : typeof target === "string" ? [target] : [];
        const joined = fields.join(" ");
        if (fields.includes("celular") || joined.includes("celular")) {
          throw conflict("Phone number already in use");
        }
        throw conflict("Email already in use");
      }
      throw error;
    }
  }

  private toDomain(user: PrismaUser): User {
    return new User({
      id: user.id,
      email: user.email,
      passwordHash: user.passwordHash,
      credentialsUpdatedAt: user.credentialsUpdatedAt,
      role: user.role,
      status: user.status as UserStatus,
      authorityVersion: user.authorityVersion,
      createdAt: user.createdAt,
      ...(user.celular != null && user.celular !== "" ? { celular: user.celular } : {}),
      ...(user.blockedFromStatus != null
        ? { blockedFromStatus: user.blockedFromStatus as UserStatus }
        : {}),
    });
  }
}
