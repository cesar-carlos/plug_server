import type { Request, Response, NextFunction } from "express";
import type { DatasetChange, CredentialChange } from "../../../domain/ports/dataset.port";
import {
  describeDataset,
  type DatasetRequest,
} from "../../../application/datasets/dataset_templates";
import type { Session } from "../../../application/datasets/dataset_reader";
import { datasets } from "../../../shared/di/datasets";
import { unauthorized, badRequest } from "../../../shared/errors/http_errors";
import { buildHttpSuccessResponseBody } from "../helpers/http_success_response";
import { getValidated } from "../middlewares/validate.middleware";
import { actor } from "./admin_directory.controller";
import { datasetReadTarget } from "../validators/datasets.validator";

function reply(res: Response, data: unknown): void {
  res.json(
    buildHttpSuccessResponseBody({ data, requestId: res.locals.requestId as string | undefined }),
  );
}
export async function authenticateDataset(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.get("Authorization") ?? "";
  if (!/^Dataset bi_[\w-]{43}$/.test(header) || req.headersDistinct.authorization?.length !== 1)
    throw unauthorized();
  if (
    req.get("X-Integration") !== undefined ||
    req.get("X-Channel") !== undefined ||
    req.get("X-Dataset-Channel") !== undefined
  )
    throw badRequest("Integration is credential-bound");
  // Only narrow the lookup. Authenticate before reporting malformed input as usual.
  const target = req.params.id === undefined ? undefined : datasetReadTarget.safeParse(req).data;
  res.locals.datasetSession = await datasets().reader.authenticate(header.slice(8), target);
  next();
}
function datasetId(res: Response): string {
  return getValidated<{ id: string }>(res, "params").id;
}
export async function manageCredential(_req: Request, res: Response): Promise<void> {
  reply(
    res,
    await datasets().admin.credential(actor(res), getValidated<CredentialChange>(res, "body")),
  );
}
function session(res: Response): Session {
  return res.locals.datasetSession as Session;
}
export async function getDatasetState(_req: Request, res: Response): Promise<void> {
  reply(
    res,
    await datasets().admin.state(
      actor(res),
      getValidated<{ agentId: string }>(res, "query").agentId,
      datasetId(res),
    ),
  );
}
export async function changeDatasetState(_req: Request, res: Response): Promise<void> {
  reply(
    res,
    await datasets().admin.change(actor(res), {
      ...getValidated<DatasetChange>(res, "body"),
      datasetId: datasetId(res),
    }),
  );
}
export function listDatasetAgents(_req: Request, res: Response): void {
  const auth = session(res);
  const unique = new Map(
    datasets()
      .reader.catalog(auth)
      .map((g) => [g.agentId, { agentId: g.agentId, name: g.agentName, available: true }]),
  );
  const items = [...unique.values()];
  reply(res, { items, total: items.length });
}
export function listDatasets(_req: Request, res: Response): void {
  const { agentId, page, pageSize } = getValidated<{
    agentId: string;
    page: number;
    pageSize: number;
  }>(res, "query");
  const items = datasets().reader.catalog(session(res), agentId);
  reply(res, {
    items: items.slice((page - 1) * pageSize, page * pageSize).map(describeDataset),
    total: items.length,
    page,
    pageSize,
  });
}
export function getDataset(_req: Request, res: Response): void {
  reply(
    res,
    datasets().reader.detail(
      session(res),
      getValidated<{ agentId: string }>(res, "query").agentId,
      datasetId(res),
    ),
  );
}
export async function executeDataset(_req: Request, res: Response): Promise<void> {
  const controller = new AbortController();
  const close = (): void => controller.abort();
  res.once("close", close);
  try {
    reply(
      res,
      await datasets().reader.execute(
        session(res),
        datasetId(res),
        getValidated<DatasetRequest>(res, "body"),
        controller.signal,
        res.locals.requestId as string,
      ),
    );
  } finally {
    res.off("close", close);
  }
}
