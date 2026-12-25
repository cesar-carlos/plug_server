import type { DirectoryActor } from "../../domain/ports/admin_directory.port";
import { randomUUID } from "node:crypto";
import type { AdminActivityStore, ActivityPage } from "../../domain/ports/admin_activity.port";
import { withAuthority } from "./prisma_admin_directory.repository";

export class PrismaAdminActivity implements AdminActivityStore {
  async list(
    actor: DirectoryActor,
    kind: "audit" | "devices",
    { page, pageSize, search }: ActivityPage,
  ): ReturnType<AdminActivityStore["list"]> {
    const paging = { skip: (page - 1) * pageSize, take: pageSize };
    return withAuthority(
      actor,
      async (tx) => {
        if (kind === "devices") {
          const where = search ? { OR: [{ clientId: search }, { installationId: search }] } : {};
          const rows = await tx.pwaSubscription.findMany({
            where,
            ...paging,
            select: { clientId: true, installationId: true, updatedAt: true },
            orderBy: [{ updatedAt: "desc" }, { installationId: "asc" }],
          });
          return {
            items: rows.map((row) => ({
              id: row.installationId,
              label: row.clientId,
              status: "subscribed",
              ownerId: row.clientId,
              revision: row.updatedAt.toISOString(),
            })),
            total: await tx.pwaSubscription.count({ where }),
          };
        }
        const where = search
          ? {
              OR: [
                { agentId: search },
                { actorUserId: search },
                { requestId: search },
                { eventType: search },
              ],
            }
          : {};
        const rows = await tx.auditEvent.findMany({
          where,
          ...paging,
          select: {
            id: true,
            eventType: true,
            actorUserId: true,
            actorRole: true,
            agentId: true,
            createdAt: true,
          },
          orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        });
        return {
          items: rows.map((row) => ({
            id: row.id,
            label: row.eventType,
            status: row.actorRole || "system",
            ...(row.actorUserId ? { ownerId: row.actorUserId } : {}),
            ...(row.agentId ? { agentId: row.agentId } : {}),
            revision: row.createdAt.toISOString(),
          })),
          total: await tx.auditEvent.count({ where }),
        };
      },
      true,
    );
  }
  async revoke(
    actor: DirectoryActor,
    installationId: string,
    clientId: string,
    updatedAt: Date,
  ): Promise<boolean> {
    return withAuthority(actor, async (tx) => {
      const result = await tx.pwaSubscription.deleteMany({
        where: { installationId, clientId, updatedAt },
      });
      if (result.count !== 1) return false;
      await tx.pwaDelivery.updateMany({
        where: { installationId, clientId, done: false },
        data: { done: true },
      });
      await tx.auditEvent.create({
        data: {
          id: randomUUID(),
          eventType: "admin.pwa.revoked",
          actorUserId: actor.id,
          actorRole: "admin",
          payloadJson: { installationId, clientId },
        },
      });
      return true;
    });
  }
}
