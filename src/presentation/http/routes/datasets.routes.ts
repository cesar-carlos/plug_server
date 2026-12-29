import { Router, type RequestHandler } from "express";
import { asyncHandler } from "../middlewares/async_handler";
import {
  requirePrincipalAuthAndFreshActiveAccount,
  requireRole,
} from "../middlewares/auth.middleware";
import { adminUserStatusRateLimit } from "../middlewares/rate_limit.middleware";
import { validateRequest } from "../middlewares/validate.middleware";
import {
  datasetScope,
  changeDataset,
  catalogQuery,
  emptyQuery,
  datasetKey,
  datasetRequest,
  credentialChange,
} from "../validators/datasets.validator";
import {
  authenticateDataset,
  manageCredential,
  listDatasetAgents,
  listDatasets,
  getDataset,
  executeDataset,
  getDatasetState,
  changeDatasetState,
} from "../controllers/datasets.controller";

const noStore: RequestHandler = (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
};
export const datasetAdminRouter = Router();
datasetAdminRouter.use(noStore, ...requirePrincipalAuthAndFreshActiveAccount, requireRole("admin"));
datasetAdminRouter.post(
  "/credentials",
  (req, res, next) => adminUserStatusRateLimit(req, res, next),
  validateRequest({ query: emptyQuery, body: credentialChange }),
  asyncHandler(manageCredential),
);
datasetAdminRouter.get(
  "/:id",
  validateRequest({ query: datasetScope, params: datasetKey }),
  asyncHandler(getDatasetState),
);
datasetAdminRouter.post(
  "/:id",
  (req, res, next) => adminUserStatusRateLimit(req, res, next),
  validateRequest({ query: emptyQuery, params: datasetKey, body: changeDataset }),
  asyncHandler(changeDatasetState),
);
export const datasetsRouter = Router();
datasetsRouter.use(noStore);
datasetsRouter.post(
  "/:id/execute",
  asyncHandler(authenticateDataset),
  validateRequest({ query: emptyQuery, body: datasetRequest, params: datasetKey }),
  asyncHandler(executeDataset),
);
datasetsRouter.use(asyncHandler(authenticateDataset));
datasetsRouter.get("/agents", validateRequest({ query: emptyQuery }), listDatasetAgents);
datasetsRouter.get("/", validateRequest({ query: catalogQuery }), listDatasets);
const detail = validateRequest({ params: datasetKey, query: datasetScope });
datasetsRouter.get("/:id", detail, getDataset);
datasetsRouter.get("/:id/schema", detail, getDataset);
