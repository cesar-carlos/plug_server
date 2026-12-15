import type { Request, Response } from "express";
import { container } from "../../../shared/di/container";
import { forbidden } from "../../../shared/errors/http_errors";
import { getAuthUser, resolveActiveAccountUser } from "../middlewares/auth.middleware";
import { getValidated } from "../middlewares/validate.middleware";
import type { RecoveryBody } from "../validators/auth.validator";

export const recoverAgentInstallation = async (_: Request, res: Response): Promise<void> => {
  const auth = getAuthUser(res);
  if (
    auth.agent_id ||
    auth.principal_type === "client" ||
    !["admin", "user"].includes(auth.role ?? "")
  )
    throw forbidden();
  const owner = await resolveActiveAccountUser(res, auth.sub);
  if (!owner.ok) throw owner.error;
  const { agentId } = getValidated<{ agentId: string }>(res, "params");
  const body = getValidated<RecoveryBody>(res, "body");
  res.setHeader("Cache-Control", "no-store");
  res.json(await container.agentInstallationService.recover(owner.value, agentId, body));
};
