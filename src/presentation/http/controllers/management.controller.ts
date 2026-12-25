import { z } from "zod";
import type { DelegatedCredentials } from "../../../application/services/management_surface.service";
import type { Request, Response, RequestHandler } from "express";
import { container } from "../../../shared/di/container";
import { env } from "../../../shared/config/env";
import { forbidden, unauthorized } from "../../../shared/errors/http_errors";
import { getValidated } from "../middlewares/validate.middleware";
import { getAuthUser, getAuthClient } from "../middlewares/auth.middleware";
import {
  managementHeaders,
  managementPage,
  managementReadHeaders,
  type ManagementPage,
  type ManagementCommand,
  type ManagementIssue,
} from "../validators/management.validator";

const originOf = (req: Request): string => {
  const value = req.get("x-mcp-origin");
  if (
    !value ||
    !env.managementOrigins.has(value) ||
    (req.get("origin") !== undefined && req.get("origin") !== value)
  )
    throw forbidden();
  return value;
};
export const protectManagement: RequestHandler = (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  originOf(req);
  next();
};
export const grantCollection =
  (principalType: "user" | "client"): ((req: Request, res: Response) => Promise<void>) =>
  async (req: Request, res: Response): Promise<void> => {
    const jwt = principalType === "client" ? getAuthClient(res) : getAuthUser(res);
    const origin = originOf(req);
    if (
      jwt.agent_id !== undefined ||
      jwt.credentials_version === undefined ||
      jwt.authority_version === undefined
    )
      throw unauthorized();
    const session = { origin, principalId: jwt.sub, principalType };
    if (req.method === "DELETE") {
      await container.managementSurface.revoke(
        session,
        getValidated<{ id: string }>(res, "params").id,
      );
      res.status(204).end();
      return;
    }
    if (req.method === "GET" || req.method === "HEAD") {
      res.json({ items: await container.managementSurface.list(session) });
      return;
    }
    const input = getValidated<ManagementIssue>(res, "body");
    if ((principalType === "client") !== (input.profile === "client")) throw forbidden();
    const result = await container.managementGrantService.issue({
      ...session,
      ...input,
      actor: "human_session",
      credentialsUpdatedAt: new Date(jwt.credentials_version),
      authorityVersion: jwt.authority_version,
    });
    if (!result.ok) {
      res.status(result.error.httpStatus).json(result.error);
      return;
    }
    res.status(result.value.proof ? 201 : 200).json(result.value);
  };
const delegatedHeaders = (req: Request): DelegatedCredentials => {
  const parsed = managementHeaders.safeParse(req.headers);
  if (!parsed.success) throw unauthorized();
  const headers = parsed.data;
  return {
    origin: originOf(req),
    proof: headers.authorization.slice(7),
    grantId: headers["x-mcp-grant-id"],
    personaId: headers["x-mcp-persona-id"] ?? null,
  };
};
const id = z.string().uuid();
const ownerClientQuery = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("clients"), ...managementPage.shape }),
  z.strictObject({ kind: z.literal("client"), clientId: id, ...managementPage.shape }),
  z.strictObject({ kind: z.literal("links"), agentId: id, ...managementPage.shape }),
  z.strictObject({ kind: z.literal("link"), agentId: id, clientId: id, ...managementPage.shape }),
]);
export const delegatedOwnerClients = async (req: Request, res: Response): Promise<void> => {
  const query = ownerClientQuery.safeParse(req.query);
  const headers = managementReadHeaders.safeParse(req.headers);
  if (!query.success || !headers.success) throw forbidden();
  res.json(
    await container.managementSurface.ownerClients(
      delegatedHeaders(req),
      headers.data["x-mcp-agent-ids"] ?? [],
      query.data,
    ),
  );
};
const adminQuery = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("verify") }),
  z.strictObject({ kind: z.literal("metrics") }),
  z.strictObject({ kind: z.literal("catalog") }),
  z.strictObject({ kind: z.literal("userAgents"), userId: id }),
  z.strictObject({ kind: z.literal("agent"), agentId: id }),
  z.strictObject({ kind: z.literal("user"), userId: id }),
]);
export const delegatedAdminRead = async (req: Request, res: Response): Promise<void> => {
  const params = adminQuery.safeParse(req.query);
  const headers = managementReadHeaders.safeParse(req.headers);
  if (!params.success || !headers.success) throw forbidden();
  res.json(
    await container.managementSurface.adminRead(
      delegatedHeaders(req),
      headers.data["x-mcp-agent-ids"] ?? [],
      params.data,
    ),
  );
};
export const adminPreview = async (req: Request, res: Response): Promise<void> => {
  const actor = getAuthUser(res);
  const params = adminQuery.safeParse(req.query);
  if (
    actor.agent_id !== undefined ||
    !params.success ||
    !["metrics", "agent", "user"].includes(params.data.kind)
  )
    throw forbidden();
  res.json(
    await container.managementSurface.adminPreview(actor.sub, {
      ...("agentId" in params.data ? { agentId: params.data.agentId } : {}),
      ...("userId" in params.data ? { userId: params.data.userId } : {}),
    }),
  );
};
export const managementRead =
  (resource: "agents" | "access-requests"): ((req: Request, res: Response) => Promise<void>) =>
  async (req: Request, res: Response): Promise<void> => {
    const page = getValidated<ManagementPage>(res, "query");
    const readHeaders = managementReadHeaders.safeParse(req.headers);
    if (!readHeaders.success) throw forbidden();
    const agentIds = readHeaders.data["x-mcp-agent-ids"];
    const approvedRequest = readHeaders.data["x-mcp-approved-request"];
    const attemptId = readHeaders.data["x-mcp-attempt-id"];
    const reviewRequest = readHeaders.data["x-mcp-review-request"];
    res.json(
      await container.managementSurface.read(
        {
          ...page,
          ...delegatedHeaders(req),
          ...(agentIds ? { agentIds } : {}),
          ...(reviewRequest ? { reviewRequest } : {}),
          ...(approvedRequest ? { approvedRequest } : {}),
          ...(attemptId ? { attemptId } : {}),
        },
        resource,
      ),
    );
  };
export const managementRequest = async (req: Request, res: Response): Promise<void> => {
  res.json(
    await container.managementSurface.request(
      delegatedHeaders(req),
      getValidated<ManagementCommand>(res, "body"),
    ),
  );
};
