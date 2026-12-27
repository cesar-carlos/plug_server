/**
 * Merges plug_agente streaming payloads (initial `rpc:response` + `rpc:chunk` rows + `rpc:complete`)
 * into a single JSON-RPC response for HTTP clients.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** Appends without `push(...source)` to avoid JS call-argument limits on very large chunks. */
const appendArrayElements = (target: unknown[], source: readonly unknown[]): void => {
  const len = source.length;
  for (let i = 0; i < len; i += 1) {
    target.push(source[i]);
  }
};

export const appendSqlStreamChunkRows = (
  target: unknown[],
  chunk: Record<string, unknown>,
): number => {
  // Transport codecs expand optional columnar chunks before this boundary.
  const chunkRows = chunk.rows;
  if (!Array.isArray(chunkRows)) {
    return 0;
  }
  appendArrayElements(target, chunkRows);
  return chunkRows.length;
};

export class SqlStreamIntegrityError extends Error {}

/** Dart streams start at zero. Legacy unindexed chunks must not mix with indexed ones. */
export class SqlStreamSequence {
  private indexed: boolean | undefined;
  private expectedChunks: number | undefined;
  private received = 0;

  public accept(chunk: Record<string, unknown>): boolean {
    const index = chunk.chunk_index;
    if (this.received === 0) this.indexed = index !== undefined;
    if (index !== (this.indexed ? this.received : undefined)) return false;

    const total = chunk.total_chunks;
    if (total !== undefined && total !== this.expectedChunks) {
      if (
        this.expectedChunks !== undefined ||
        typeof total !== "number" ||
        !Number.isSafeInteger(total)
      ) {
        return false;
      }
      this.expectedChunks = total;
    }
    if (this.expectedChunks !== undefined && this.received >= this.expectedChunks) return false;
    this.received++;
    return true;
  }

  public get count(): number {
    return this.received;
  }

  public get complete(): boolean {
    return this.expectedChunks === undefined || this.received === this.expectedChunks;
  }
}

export const mergeSqlStreamRpcResponse = (
  initialRpc: unknown,
  chunks: readonly Record<string, unknown>[],
  complete: Record<string, unknown>,
): unknown => {
  const sequence = new SqlStreamSequence();
  const rows: unknown[] = [];
  for (const chunk of chunks) {
    if (!sequence.accept(chunk))
      throw new SqlStreamIntegrityError("Invalid SQL stream chunk sequence");
    appendSqlStreamChunkRows(rows, chunk);
  }
  return mergeSqlStreamRpcResponseRows(initialRpc, rows, complete, true, sequence);
};

const mergeSqlStreamRpcResponseRows = (
  initialRpc: unknown,
  appendedRows: readonly unknown[],
  complete: Record<string, unknown>,
  takeOwnership: boolean,
  sequence?: SqlStreamSequence,
): unknown => {
  const envelope = isRecord(initialRpc) ? initialRpc : null;
  if (!envelope) {
    return initialRpc;
  }

  const result = isRecord(envelope.result) ? envelope.result : null;
  if (!result) {
    return initialRpc;
  }

  const terminalStatus = complete.terminal_status;
  if (terminalStatus === "aborted" || terminalStatus === "error") {
    throw new SqlStreamIntegrityError(
      `Agent SQL stream ended with terminal_status=${terminalStatus}`,
    );
  }

  const initialRows = Array.isArray(result.rows) ? result.rows : [];
  if (terminalStatus !== undefined || sequence?.complete === false) {
    throw new SqlStreamIntegrityError("Incomplete SQL stream");
  }
  const totalRows = initialRows.length + appendedRows.length;
  if (complete.total_rows !== undefined && complete.total_rows !== totalRows) {
    throw new SqlStreamIntegrityError("SQL stream total_rows does not match received rows");
  }
  const rows =
    takeOwnership && initialRows.length === 0
      ? appendedRows
      : appendedRows.length === 0
        ? initialRows.slice()
        : (() => {
            const mergedRows = initialRows.slice();
            appendArrayElements(mergedRows, appendedRows);
            return mergedRows;
          })();

  const { stream_id: _streamId, ...mergedResult } = result;
  mergedResult.rows = rows;
  mergedResult.total_rows = totalRows;
  // The initial row_count describes only the opening frame. Keep absent/null counts intact.
  if (typeof result.row_count === "number") mergedResult.row_count = totalRows;

  return {
    ...envelope,
    result: mergedResult,
  };
};

export const mergeSqlStreamRpcResponseWithAppendedRows = (
  initialRpc: unknown,
  appendedRows: readonly unknown[],
  complete: Record<string, unknown>,
): unknown => mergeSqlStreamRpcResponseRows(initialRpc, appendedRows, complete, false);

/** Consumes the private accumulator; the caller must detach it before this call. */
export const mergeSqlStreamRpcResponseWithOwnedRows = (
  initialRpc: unknown,
  appendedRows: unknown[],
  complete: Record<string, unknown>,
  sequence?: SqlStreamSequence,
): unknown => mergeSqlStreamRpcResponseRows(initialRpc, appendedRows, complete, true, sequence);

/** Row count from `result.rows` in the initial `rpc:response` envelope (REST materialization budgeting). */
export const countSqlExecuteResultRowsInEnvelope = (envelope: unknown): number => {
  const record = isRecord(envelope) ? envelope : null;
  if (!record) {
    return 0;
  }
  const result = isRecord(record.result) ? record.result : null;
  if (!result) {
    return 0;
  }
  const initialRows = result.rows;
  return Array.isArray(initialRows) ? initialRows.length : 0;
};

/** Row count from a single `rpc:chunk` payload's `rows` array. */
export const countSqlStreamChunkRows = (chunk: Record<string, unknown>): number => {
  const chunkRows = chunk.rows;
  return Array.isArray(chunkRows) ? chunkRows.length : 0;
};
