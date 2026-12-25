import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type {
  DirectoryItem,
  DirectoryPage,
  DirectoryQuery,
} from "../../domain/ports/admin_directory.port";

function version(...values: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

// Separate the proof shown in the queue from both the raw code and its persisted digest.
export function registrationRevision(id: string, authority: number, tokenId: string): string {
  return version("admin-registration", id, authority, tokenId);
}

export const agentProjection = {
  agentId: true,
  name: true,
  status: true,
  updatedAt: true,
  agentIdentities: { select: { userId: true, installationVersion: true } },
} as const;
export function directoryAgent(
  agent: Prisma.AgentGetPayload<{ select: typeof agentProjection }>,
): DirectoryItem {
  const current = agent.agentIdentities[0];
  return {
    id: agent.agentId,
    label: agent.name,
    status: agent.status,
    ...(current ? { ownerId: current.userId } : {}),
    revision: version(
      "agent",
      agent.agentId,
      agent.status,
      agent.updatedAt,
      current?.userId,
      current?.installationVersion,
    ),
  };
}

export async function readDirectory(
  tx: Prisma.TransactionClient,
  query: DirectoryQuery,
): Promise<DirectoryPage> {
  const { kind, page, pageSize } = query;
  const range = { skip: (page - 1) * pageSize, take: pageSize };
  const search = query.search?.replace(/[\\%_]/g, "\\$&");
  const filter = search ? { contains: search, mode: "insensitive" as const } : undefined;
  if (kind === "agents") {
    const where: Prisma.AgentWhereInput = filter
      ? { OR: [{ agentId: filter }, { name: filter }] }
      : {};
    const agents = await tx.agent.findMany({
      where,
      ...range,
      select: agentProjection,
      orderBy: { agentId: "asc" },
    });
    return {
      items: agents.map(directoryAgent),
      page,
      pageSize,
      total: await tx.agent.count({ where }),
    };
  }
  if (kind === "clients") {
    const where: Prisma.ClientWhereInput = filter
      ? { OR: [{ id: filter }, { email: filter }, { name: filter }, { lastName: filter }] }
      : {};
    const clients = await tx.client.findMany({
      where,
      ...range,
      select: { id: true, email: true, userId: true, status: true, authorityVersion: true },
      orderBy: { id: "asc" },
    });
    return {
      items: clients.map((row) => ({
        id: row.id,
        label: row.email,
        ownerId: row.userId,
        status: row.status,
        revision: version("client", row.id, row.authorityVersion, row.status),
      })),
      page,
      pageSize,
      total: await tx.client.count({ where }),
    };
  }
  const queue = kind === "registrations";
  const where: Prisma.UserWhereInput = {
    ...(filter ? { OR: [{ id: filter }, { email: filter }] } : {}),
    ...(queue
      ? {
          status: "pending",
          role: "user",
          registrationApprovalToken: { is: { expiresAt: { gt: new Date() } } },
        }
      : {}),
  };
  const users = await tx.user.findMany({
    where,
    ...range,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      email: true,
      status: true,
      authorityVersion: true,
      registrationApprovalToken: queue ? { select: { id: true } } : false,
    },
  });
  return {
    items: users.map((row) => ({
      id: row.id,
      label: row.email,
      status: row.status,
      revision:
        queue && row.registrationApprovalToken
          ? registrationRevision(row.id, row.authorityVersion, row.registrationApprovalToken.id)
          : version("user", row.id, row.authorityVersion, row.status),
    })),
    page,
    pageSize,
    total: await tx.user.count({ where }),
  };
}
