import type { Request, Response } from "express";
import type {
  DirectoryActor,
  DirectoryQuery,
  RegistrationDecision,
} from "../../../domain/ports/admin_directory.port";
import { adminDirectory } from "../../../shared/di/admin_directory";
import { forbidden } from "../../../shared/errors/http_errors";
import { buildHttpSuccessResponseBody } from "../helpers/http_success_response";
import { getAuthUser } from "../middlewares/auth.middleware";
import { getValidated } from "../middlewares/validate.middleware";

export function actor(response: Response): DirectoryActor {
  const user = getAuthUser(response);
  if (
    user.principal_type !== "user" ||
    user.role !== "admin" ||
    user.agent_id !== undefined ||
    user.authority_version === undefined ||
    user.credentials_version === undefined
  )
    throw forbidden();
  return {
    id: user.sub,
    authorityVersion: user.authority_version,
    credentialsVersion: user.credentials_version,
    requestId: response.locals.requestId as string | undefined,
  };
}
export async function listDirectory(_request: Request, response: Response): Promise<void> {
  const principal = actor(response);
  const data = await adminDirectory.list(
    principal,
    getValidated<DirectoryQuery>(response, "query"),
  );
  response.status(200).json(buildHttpSuccessResponseBody({ data, requestId: principal.requestId }));
}
export async function decideRegistration(_request: Request, response: Response): Promise<void> {
  const { userId } = getValidated<{ userId: string }>(response, "params");
  const body = getValidated<Omit<RegistrationDecision, "userId">>(response, "body");
  await adminDirectory.decide(actor(response), { ...body, userId });
  response.status(204).end();
}
export async function transferAgent(_request: Request, response: Response): Promise<void> {
  const { agentId } = getValidated<{ agentId: string }>(response, "params");
  const body = getValidated<{ revision: string; newOwnerId: string }>(response, "body");
  await adminDirectory.change(actor(response), { ...body, agentId, kind: "transfer" });
  response.status(204).end();
}
export async function reactivateAgent(_request: Request, response: Response): Promise<void> {
  const { agentId } = getValidated<{ agentId: string }>(response, "params");
  const { revision } = getValidated<{ revision: string }>(response, "body");
  await adminDirectory.change(actor(response), { agentId, revision, kind: "reactivate" });
  response.status(204).end();
}
