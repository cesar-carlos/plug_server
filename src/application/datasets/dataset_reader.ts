import { randomUUID } from "node:crypto";
import type { DatasetRepository, DatasetTarget, ReadGrant } from "../../domain/ports/dataset.port";
import type { DispatchRpcResult } from "../agent_commands/execute_agent_command";
import { commandOutcomeUnknown } from "../../shared/errors/uncertain_delivery";
import { AppError } from "../../shared/errors/app_error";
import { forbidden, serviceUnavailable } from "../../shared/errors/http_errors";
import { AgentThrottle, DatasetRateLimit, DatasetThrottle } from "./dataset_rate_limit";
import { keyHash } from "./dataset_admin";
import { DatasetCursors } from "./dataset_cursors";
import { assertDatasetPageSize } from "./dataset_page_size";
import { readCommand, describeDataset, verifyPage, type DatasetRequest } from "./dataset_templates";
import { logger } from "../../shared/utils/logger";

export interface DatasetBridge {
  token(grant: ReadGrant): string | undefined;
  check(grant: ReadGrant): void;
  dispatch(input: {
    agentId: string;
    command: ReturnType<typeof readCommand>;
    signal: AbortSignal;
    timeoutMs: number;
    authorizeDataset: () => Promise<void>;
  }): Promise<DispatchRpcResult>;
}
export interface Session {
  readonly hash: string;
  readonly grants: ReadGrant[];
}
const maxInFlight = 2;
const timeoutMs = 30000;
export class DatasetReader {
  private readonly cursors = new DatasetCursors();
  private readonly rate = new DatasetRateLimit();
  private readonly inflight = new Map<string, number>();
  constructor(
    private readonly repository: Pick<DatasetRepository, "resolve">,
    private readonly bridge: DatasetBridge,
  ) {}
  async authenticate(credential: string, target?: DatasetTarget): Promise<Session> {
    const hash = keyHash(credential);
    return { hash, grants: await this.repository.resolve(hash, target) };
  }
  private permit(
    session: Session,
    agentId: string,
    datasetId: string,
  ): { grant: ReadGrant; token: string } {
    const grant = session.grants.find(
      (g) => g.published && g.agentId === agentId && g.datasetId === datasetId,
    );
    if (!grant) throw forbidden();
    const token = this.bridge.token(grant);
    if (!token) throw forbidden();
    this.bridge.check(grant);
    return { grant, token };
  }
  catalog(session: Session, agentId?: string): ReadGrant[] {
    return session.grants.filter((g) => {
      if (!g.published || (agentId && agentId !== g.agentId) || !this.bridge.token(g)) return false;
      try {
        this.bridge.check(g);
        return true;
      } catch (error) {
        if (
          error instanceof AppError &&
          ["SERVICE_UNAVAILABLE", "CAPABILITY_UNAVAILABLE"].includes(error.code)
        )
          return false;
        throw error;
      }
    });
  }
  detail(session: Session, agentId: string, datasetId: string): ReturnType<typeof describeDataset> {
    return describeDataset(this.permit(session, agentId, datasetId).grant);
  }
  async execute(
    session: Session,
    datasetId: string,
    request: DatasetRequest,
    signal: AbortSignal,
    requestId: string,
  ): Promise<{
    columns: ReturnType<typeof describeDataset>["columns"];
    rows: ReturnType<typeof verifyPage>["rows"];
    pagination: { hasMore: boolean; nextCursor: string | null };
    schemaVersion: number;
  }> {
    const { hash } = session;
    const start = performance.now();
    const { agentId, parameters, pagination } = request;
    const { grant, token } = this.permit(session, agentId, datasetId);
    const detail = describeDataset(grant);
    if (
      grant.company !== parameters.CodEmpresa ||
      grant.branch !== (parameters.CodFilial ?? grant.branch)
    )
      throw forbidden();
    const active = this.inflight.get(grant.clientId) ?? 0;
    if (active >= maxInFlight) throw new DatasetThrottle(1000);
    this.inflight.set(grant.clientId, active + 1);
    const rpcId = randomUUID();
    let count: number | undefined;
    let failure = "DATASET_READ_FAILED";
    try {
      const binding = keyHash(
        JSON.stringify([
          hash,
          agentId,
          datasetId,
          grant.template,
          grant.generation,
          grant.identityHash,
          grant.database,
          grant.channel,
          detail.schemaVersion,
          parameters,
          pagination.pageSize,
        ]),
      );
      const position = this.cursors.peek(binding, pagination.cursor);
      this.rate.check(agentId);
      const authorizeDataset = async (): Promise<void> => {
        const { grant: fresh } = this.permit(
          { hash, grants: await this.repository.resolve(hash, { agentId, datasetId }) },
          agentId,
          datasetId,
        );
        if (
          !fresh.published ||
          fresh.generation !== grant.generation ||
          fresh.ownerId !== grant.ownerId ||
          fresh.identityHash !== grant.identityHash ||
          fresh.company !== grant.company ||
          fresh.branch !== grant.branch ||
          this.bridge.token(fresh) !== token
        )
          throw forbidden();
      };
      const result = await this.bridge.dispatch({
        agentId,
        command: readCommand(grant, request, token, rpcId, position.native),
        timeoutMs,
        signal,
        authorizeDataset: async () => {
          await authorizeDataset();
          // Recheck after queueing. Admission and cursor consumption must not yield.
          this.rate.admit(agentId, () => {
            if (pagination.cursor) this.cursors.take(binding, pagination.cursor);
          });
        },
      });
      if (!("response" in result)) throw serviceUnavailable();
      const page = verifyPage(
        result.response,
        rpcId,
        request,
        grant.branch,
        position.page,
        position.last,
        grant.template,
        position.native,
      );
      assertDatasetPageSize(page.rows);
      await authorizeDataset();
      const nextCursor = this.cursors.advance(
        position,
        page.pagination.next_cursor,
        page.rows.at(-1)?.id ?? position.last,
        keyHash(JSON.stringify(page.column_metadata ?? null)),
      );
      count = page.rows.length;
      return {
        columns: detail.columns,
        rows: page.rows,
        pagination: { hasMore: nextCursor !== null, nextCursor },
        schemaVersion: detail.schemaVersion,
      };
    } catch (error) {
      if (error instanceof AgentThrottle) this.rate.pause(agentId, error.waitMs);
      if (
        error instanceof AppError &&
        [
          "DATASET_PAGE_INVALID",
          "DATASET_CURSOR_INVALID",
          "DATASET_RPC_ERROR",
          "FORBIDDEN",
          "UNAUTHORIZED",
          "CAPABILITY_UNAVAILABLE",
          "TOO_MANY_REQUESTS",
        ].includes(error.code)
      ) {
        failure = error.code;
        throw error;
      }
      throw new AppError("Unable to complete the dataset read.", {
        statusCode: 503,
        code: failure,
        details: {
          retryable: false,
          ...(error instanceof AppError && error.details === commandOutcomeUnknown
            ? commandOutcomeUnknown
            : { outcomeUnknown: true }),
        },
      });
    } finally {
      const left = (this.inflight.get(grant.clientId) ?? 1) - 1;
      if (left) this.inflight.set(grant.clientId, left);
      else this.inflight.delete(grant.clientId);
      logger.info("dataset_read", {
        requestId,
        rpcId,
        agentId,
        channel: grant.channel,
        datasetId,
        count,
        durationMs: Math.round(performance.now() - start),
        outcome: count === undefined ? failure : "ok",
      });
    }
  }
}
