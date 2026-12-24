/**
 * F08 gestão SQL policy. Not wired into production dispatch.
 * Documents missing pin guarantees and classifies R015–R022 without executing SQL.
 */

export const GESTAO_F08_RPC = [
  "sql.describeSchema",
  "sql.bulkInsert",
  "sql.cancel",
  "sql.execute",
  "sql.executeBatch",
  "sql.operation.execute",
  "sql.operation.get",
  "sql.operation.cancel",
] as const;

export type GestaoF08Rpc = (typeof GESTAO_F08_RPC)[number];

export type GestaoF08SqlEffect = "select" | "insert" | "update" | "delete";

export type GestaoF08BatchKind = "read_only" | "mixed_or_write";

export const GESTAO_F08_EXTENSIONS = [
  "f08.bulkInsert.atomicity.v1",
  "f08.executeBatch.write.v1",
] as const;

export const classifyPublishedBatch = (
  effects: readonly GestaoF08SqlEffect[],
): GestaoF08BatchKind =>
  effects.some((effect) => effect !== "select") ? "mixed_or_write" : "read_only";

// R016 v1 has no executing-connection identity or durable outcome lookup.
// Even a fully transactional insert cannot satisfy the management contract.
export const bulkInsertAvailable = (_atomicityProven: boolean): false => false;

export const cancelAllowedAfterRotation = (
  originalFingerprint: string,
  currentFingerprint: string,
  rotated: boolean,
): boolean => !rotated && originalFingerprint === currentFingerprint && originalFingerprint !== "";

export const batchWriteRequiresExtension = (kind: GestaoF08BatchKind): boolean =>
  kind === "mixed_or_write";
