import { Router } from "express";
import {
  adminPreview,
  delegatedAdminRead,
  delegatedOwnerClients,
  grantCollection,
  managementRead,
  managementRequest,
  protectManagement,
} from "../controllers/management.controller";
import { asyncHandler } from "../middlewares/async_handler";
import {
  requireClientAuthAndFreshActiveAccount,
  requirePrincipalAuthAndFreshActiveAccount,
  requireRole,
} from "../middlewares/auth.middleware";
import { credentialAuthRateLimit } from "../middlewares/rate_limit.middleware";
import { validateRequest } from "../middlewares/validate.middleware";
import {
  managementIssue,
  managementCommand,
  managementGrantId,
  managementPage,
} from "../validators/management.validator";

export const createManagementRouter = (): Router => {
  const router = Router();
  for (const principal of ["client", "user"] as const) {
    const path =
      principal === "client" ? "/client-auth/management-grants" : "/auth/management-grants";
    const auth =
      principal === "client"
        ? requireClientAuthAndFreshActiveAccount
        : [...requirePrincipalAuthAndFreshActiveAccount, requireRole("user", "admin")];
    const handler = asyncHandler(grantCollection(principal));
    router.post(
      path,
      protectManagement,
      (req, res, next) => credentialAuthRateLimit(req, res, next),
      ...auth,
      validateRequest({ body: managementIssue }),
      handler,
    );
    router.get(path, protectManagement, ...auth, handler);
    router.delete(
      path + "/:id",
      protectManagement,
      (req, res, next) => credentialAuthRateLimit(req, res, next),
      ...auth,
      validateRequest({ params: managementGrantId }),
      handler,
    );
  }
  router.get("/management/owner-clients", protectManagement, asyncHandler(delegatedOwnerClients));
  router.get("/management/admin", protectManagement, asyncHandler(delegatedAdminRead));
  router.get(
    "/management/admin-review",
    protectManagement,
    ...requirePrincipalAuthAndFreshActiveAccount,
    requireRole("admin"),
    asyncHandler(adminPreview),
  );
  for (const resource of ["agents", "access-requests"] as const) {
    router.get(
      "/management/" + resource,
      protectManagement,
      validateRequest({ query: managementPage }),
      asyncHandler(managementRead(resource)),
    );
  }
  router.post(
    "/management/access-requests",
    protectManagement,
    (req, res, next) => credentialAuthRateLimit(req, res, next),
    validateRequest({ body: managementCommand }),
    asyncHandler(managementRequest),
  );
  return router;
};
