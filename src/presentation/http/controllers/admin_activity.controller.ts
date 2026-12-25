import type { Request, Response } from "express";
import type { ActivityPage } from "../../../domain/ports/admin_activity.port";
import { adminActivity } from "../../../shared/di/admin_activity";
import { getValidated } from "../middlewares/validate.middleware";
import { buildHttpSuccessResponseBody } from "../helpers/http_success_response";
import { actor } from "./admin_directory.controller";

export const listActivity =
  (kind: "audit" | "devices") =>
  async (_req: Request, res: Response): Promise<void> => {
    res.setHeader("Cache-Control", "no-store");
    const data = await adminActivity.list(
      actor(res),
      kind,
      getValidated<ActivityPage>(res, "query"),
    );
    res.json(
      buildHttpSuccessResponseBody({ data, requestId: res.locals.requestId as string | undefined }),
    );
  };
export const revokeDevice = async (_req: Request, res: Response): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  const { installationId } = getValidated<{ installationId: string }>(res, "params");
  const { clientId, revision } = getValidated<{ clientId: string; revision: string }>(res, "body");
  await adminActivity.revoke(actor(res), installationId, clientId, revision);
  res.status(204).end();
};
