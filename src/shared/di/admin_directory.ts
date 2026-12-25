import { AdminDirectoryService } from "../../application/services/admin_directory.service";
import { PrismaAdminDirectory } from "../../infrastructure/repositories/prisma_admin_directory.repository";
import { env } from "../config/env";
import { container } from "./container";

export const adminDirectory = new AdminDirectoryService(
  env.persistenceMode === "memory" ? null : new PrismaAdminDirectory(),
  container.emailSender,
  container.invalidateRetiredAgent,
);
