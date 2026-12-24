import type { Result } from "../../shared/errors/result";
import { randomUUID } from "node:crypto";

import { ok } from "../../shared/errors/result";
import { managementError as err, type ManagementResult } from "../management/management_result";
import type { H03ErroV1, H03PedidoMinimoV1 } from "../management/h03_contract.v1";
import type {
  ManagementGrantProofPresentation,
  ManagementGrantService,
} from "./management_grant.service";

/**
 * H02 cycle shapes consumed by H03. Keep local so this worktree does not
 * edit gestao-h02. T01/M03 wire {@link AccessCyclePort} to
 * `ClientAgentAccessCycleService`.
 */
export interface H03AccessPedido {
  readonly requestId: string;
  readonly roundId: string;
  readonly revision: number;
  readonly clientId: string;
  readonly agentId: string;
  readonly estado: string;
}

export interface H03AccessRequestResult {
  readonly requested: readonly string[];
  readonly alreadyApproved: readonly string[];
  readonly reopened: readonly string[];
  readonly newRequests: readonly string[];
  readonly debounced: readonly string[];
}

export interface AccessCyclePort {
  readPair(input: {
    readonly clientId: string;
    readonly agentId: string;
    readonly viewer: "client" | "owner";
  }): Promise<H03AccessPedido | null>;
  requestAccess(clientId: string, agentIds: string[]): Promise<Result<H03AccessRequestResult>>;
}

const deny = (supportId: string, message: string): ManagementResult<never> => {
  void message;
  return err({
    code: "GESTAO_FORBIDDEN",
    httpStatus: 403,
    supportId,
    retry: false,
  });
};

/**
 * Grant-gated façade over the H02 request cycle. Decisions stay on the
 * human session; a Bearer proof may only prepare a review.
 */
export class ManagementGrantAccessService {
  constructor(
    private readonly grants: ManagementGrantService,
    private readonly cycle: AccessCyclePort,
  ) {}

  async requestAccess(input: {
    readonly presentation: ManagementGrantProofPresentation;
    readonly clientId: string;
    readonly agentIds: readonly string[];
    readonly action:
      "primeiro_pedido_selecionados" | "primeiro_pedido_novo_id" | "reenviar" | "reabrir";
  }): Promise<ManagementResult<H03AccessRequestResult>> {
    const authorized = await this.grants.authorize(input.presentation, {
      action: input.action,
      clientId: input.clientId,
      agentId: input.agentIds[0] ?? null,
      agentIds: input.agentIds,
    });
    if (!authorized.ok) {
      return authorized;
    }
    const result = await this.cycle.requestAccess(input.clientId, [...input.agentIds]);
    if (!result.ok) {
      const supportId = randomUUID();
      const status = result.error.statusCode;
      return err({
        code: status === 409 ? "GESTAO_VERSION_CONFLICT" : "GESTAO_FORBIDDEN",
        httpStatus: status === 409 ? 409 : 403,
        supportId,
        retry: false,
      });
    }
    return ok(result.value);
  }

  async readPair(input: {
    readonly presentation: ManagementGrantProofPresentation;
    readonly clientId: string;
    readonly agentId: string;
    readonly viewer: "client" | "owner";
  }): Promise<ManagementResult<H03AccessPedido | H03PedidoMinimoV1 | null>> {
    const authorized = await this.grants.authorize(input.presentation, {
      action: "consultar",
      clientId: input.clientId,
      agentId: input.agentId,
    });
    if (!authorized.ok) {
      return this.readMinimumIfOwnAttempt(input, authorized.error);
    }
    return ok(
      await this.cycle.readPair({
        clientId: input.clientId,
        agentId: input.agentId,
        viewer: input.viewer,
      }),
    );
  }

  async prepareDecision(input: {
    readonly presentation: ManagementGrantProofPresentation;
    readonly clientId: string;
    readonly agentId: string;
  }): Promise<ManagementResult<{ readonly requestId: string | null }>> {
    const authorized = await this.grants.authorize(input.presentation, {
      action: "preparar_decisao",
      clientId: input.clientId,
      agentId: input.agentId,
    });
    if (!authorized.ok) {
      return authorized;
    }
    const pedido = await this.cycle.readPair({
      clientId: input.clientId,
      agentId: input.agentId,
      viewer: "owner",
    });
    return ok({ requestId: pedido?.requestId ?? null });
  }

  decideByDelegatedProof(supportId: string): ManagementResult<never> {
    return deny(supportId, "Delegated credential cannot decide");
  }

  private async readMinimumIfOwnAttempt(
    input: {
      readonly presentation: ManagementGrantProofPresentation;
      readonly clientId: string;
      readonly agentId: string;
      readonly viewer: "client" | "owner";
    },
    consultarError: H03ErroV1,
  ): Promise<ManagementResult<H03AccessPedido | H03PedidoMinimoV1 | null>> {
    const granted = await this.grants.authorize(input.presentation, {
      action: "primeiro_pedido_selecionados",
      clientId: input.clientId,
      agentId: input.agentId,
      agentIds: [input.agentId],
    });
    const newId = granted.ok
      ? granted
      : await this.grants.authorize(input.presentation, {
          action: "primeiro_pedido_novo_id",
          clientId: input.clientId,
          agentId: input.agentId,
          agentIds: [input.agentId],
        });
    if (!newId.ok) {
      return err(consultarError);
    }
    const pedido = await this.cycle.readPair({
      clientId: input.clientId,
      agentId: input.agentId,
      viewer: input.viewer,
    });
    if (!pedido) {
      return ok(null);
    }
    return ok({
      requestId: pedido.requestId,
      agentId: pedido.agentId,
      estado: asMinimoEstado(pedido.estado),
    });
  }
}

const asMinimoEstado = (estado: string): H03PedidoMinimoV1["estado"] => {
  if (
    estado === "pending" ||
    estado === "approved" ||
    estado === "rejected" ||
    estado === "expired" ||
    estado === "revoked"
  ) {
    return estado;
  }
  return "unknown";
};
