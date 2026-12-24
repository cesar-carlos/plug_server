import type { Request, Response, NextFunction } from "express";
import {
  canReadAgentByLink,
  resolveAgentListAuthorization,
} from "../../../application/policies/agent_visibility.policy";
import { container } from "../../../shared/di/container";
import { forbidden } from "../../../shared/errors/http_errors";
import { createSnapshotSender, sendJsonWithWeakETag } from "../helpers/weak_etag";
import type { PaginatedAgentList } from "../../../domain/repositories/agent.repository.interface";
import { getValidated } from "../middlewares/validate.middleware";
import { getAuthUser, getCurrentManagementRole } from "../middlewares/auth.middleware";
import type {
  AgentIdParam,
  CatalogScopeQuery,
  ListAgentsQuery,
} from "../validators/agent_catalog.validator";
import { toAgentCatalogDto } from "../serializers/agent_catalog.serializer";

export { toAgentCatalogDto };

const sendCatalogPage = createSnapshotSender((page: PaginatedAgentList) => ({
  agents: page.items.map(toAgentCatalogDto),
  count: page.items.length,
  total: page.total,
  page: page.page,
  pageSize: page.pageSize,
}));

export const listAgents = async (
  request: Request,
  response: Response,
  next: NextFunction,
): Promise<void> => {
  const authUser = {
    ...getAuthUser(response),
    currentRole: getCurrentManagementRole(response) ?? "user",
  };
  const query = getValidated<ListAgentsQuery>(response, "query");
  const authorization = resolveAgentListAuthorization(authUser, query.scope);
  if (authorization === null) {
    next(forbidden("Insufficient permissions"));
    return;
  }

  const baseFilter = {
    ...(query?.status !== undefined ? { status: query.status } : {}),
    ...(query?.search !== undefined ? { search: query.search } : {}),
    ...(query?.page !== undefined ? { page: query.page } : {}),
    ...(query?.pageSize !== undefined ? { pageSize: query.pageSize } : {}),
  };
  const pageResult = await container.agentCatalogService.listVisiblePage(
    authUser,
    baseFilter,
    authorization,
  );
  sendCatalogPage(request, response, pageResult);
};

export const getAgent = async (
  request: Request,
  response: Response,
  next: NextFunction,
): Promise<void> => {
  const authUser = {
    ...getAuthUser(response),
    currentRole: getCurrentManagementRole(response) ?? "user",
  };
  const { agentId } = getValidated<AgentIdParam>(response, "params");
  const query = getValidated<CatalogScopeQuery>(response, "query");
  const authorization = resolveAgentListAuthorization(authUser, query.scope);
  if (authorization === null) {
    next(forbidden("Insufficient permissions"));
    return;
  }

  const hasAccess = await canReadAgentByLink(
    authUser,
    agentId,
    (userId, id) => container.userAgentService.isAgentLinkedToUser(userId, id),
    authorization,
  );
  if (!hasAccess) {
    next(forbidden("Insufficient permissions"));
    return;
  }

  const result = await container.agentCatalogService.findById(agentId);
  if (!result.ok) {
    next(result.error);
    return;
  }
  const payload = { agent: toAgentCatalogDto(result.value) };
  sendJsonWithWeakETag(request, response, payload);
};

export const deactivateAgent = async (
  _request: Request,
  response: Response,
  next: NextFunction,
): Promise<void> => {
  const { agentId } = getValidated<AgentIdParam>(response, "params");
  const result = await container.agentCatalogService.deactivate(
    agentId,
    _request.get("X-MCP-Expected-Version"),
  );
  if (!result.ok) {
    next(result.error);
    return;
  }
  response.status(200).json({ agent: toAgentCatalogDto(result.value) });
};
