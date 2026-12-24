import type { ManagementGrant } from "../../domain/entities/management_grant.entity";
import { normalizeGrantActions } from "../../domain/management/grant_actions";
import {
  filterItemsByGrantAgents,
  paginateAfterFilter,
} from "../../domain/management/grant_authorization";
import { ok } from "../../shared/errors/result";
import { managementError as err, type ManagementResult } from "../management/management_result";
import type {
  H03ErroV1,
  H03PedidoMinimoV1,
  H03ProjectionPageV1,
} from "../management/h03_contract.v1";

export interface ManagementAgentRow {
  readonly agentId: string;
  readonly name: string;
  readonly ownerUserId?: string;
}

export interface ManagementAccessRequestRow {
  readonly requestId: string;
  readonly clientId: string;
  readonly agentId: string;
  readonly estado: H03PedidoMinimoV1["estado"];
  readonly roundId: string;
  readonly revision: number;
}

const projectionError = (supportId: string): H03ErroV1 => ({
  code: "GESTAO_FORBIDDEN",
  httpStatus: 403,
  supportId,
  retry: false,
});

/**
 * Delegated listings. Filter by the grant before pagination and totals.
 * Never reuse an admin catalog to answer a personal token.
 */
export class ManagementGrantProjectionService {
  projectAgents(input: {
    readonly grant: ManagementGrant;
    readonly items: readonly ManagementAgentRow[];
    readonly offset: number;
    readonly limit: number;
  }): H03ProjectionPageV1<ManagementAgentRow> {
    const filtered = filterItemsByGrantAgents({
      items: input.items,
      agentIdOf: (item) => item.agentId,
      grant: { actions: input.grant.actions, agentIds: input.grant.agentIds },
    });
    const page = paginateAfterFilter({
      items: filtered,
      offset: input.offset,
      limit: input.limit,
    });
    return {
      items: page.items,
      total: page.total,
      offset: Math.max(0, input.offset),
      limit: Math.max(1, Math.min(100, input.limit)),
    };
  }

  projectAccessRequests(input: {
    readonly grant: ManagementGrant;
    readonly items: readonly ManagementAccessRequestRow[];
    readonly offset: number;
    readonly limit: number;
  }): ManagementResult<H03ProjectionPageV1<ManagementAccessRequestRow | H03PedidoMinimoV1>> {
    const actions = new Set(normalizeGrantActions(input.grant.actions));
    const scoped = input.items.filter((item) => {
      if (input.grant.clientId !== undefined && item.clientId !== input.grant.clientId) {
        return false;
      }
      const allowedAgents = input.grant.agentIds ?? [];
      return allowedAgents.includes(item.agentId);
    });
    const page = paginateAfterFilter({
      items: scoped,
      offset: input.offset,
      limit: input.limit,
    });
    if (!actions.has("consultar")) {
      return ok({
        items: page.items.map((item): H03PedidoMinimoV1 => ({
          requestId: item.requestId,
          agentId: item.agentId,
          estado: item.estado,
        })),
        total: page.total,
        offset: Math.max(0, input.offset),
        limit: Math.max(1, Math.min(100, input.limit)),
      });
    }
    return ok({
      items: page.items,
      total: page.total,
      offset: Math.max(0, input.offset),
      limit: Math.max(1, Math.min(100, input.limit)),
    });
  }

  refuseAdminCatalogForPersonalToken(input: {
    readonly grant: ManagementGrant;
    readonly catalogKind: "admin" | "personal";
    readonly supportId: string;
  }): ManagementResult<true> {
    if (input.catalogKind === "admin" && input.grant.profile !== "admin") {
      return err(projectionError(input.supportId));
    }
    if (input.catalogKind === "admin" && input.grant.profile === "admin") {
      const actions = normalizeGrantActions(input.grant.actions);
      if (!actions.includes("consultar") || (input.grant.agentIds ?? []).length === 0) {
        return err(projectionError(input.supportId));
      }
    }
    return ok(true);
  }

  refuseDecisionByDelegatedProof(supportId: string): ManagementResult<never> {
    return err({
      code: "GESTAO_FORBIDDEN",
      httpStatus: 403,
      supportId,
      retry: false,
    });
  }
}
