import { env } from "../config/env";
import { AdminActivityService } from "../../application/services/admin_activity.service";
import { PrismaAdminActivity } from "../../infrastructure/repositories/prisma_admin_activity";
export const adminActivity = new AdminActivityService(
  env.persistenceMode === "memory" ? undefined : new PrismaAdminActivity(),
);
