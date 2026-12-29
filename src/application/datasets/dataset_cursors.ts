import { randomBytes } from "node:crypto";
import { AppError } from "../../shared/errors/app_error";
import { tooManyRequests } from "../../shared/errors/http_errors";
import { invalidPage } from "./dataset_templates";
import { keyHash } from "./dataset_admin";

const ttl = 5 * 60_000;
const capacity = 512;
const maxPages = 1000;
interface Position {
  readonly binding: string;
  readonly page: number;
  readonly last: number;
  readonly native?: string;
  readonly seen: Set<string>;
  readonly metadata?: string;
}
/** Single-process affinity. A failed continuation cannot be replayed or silently restarted. */
export class DatasetCursors {
  private readonly active = new Map<string, { position: Position; expires: number }>();
  peek(binding: string, cursor?: string | null): Position {
    if (!cursor) return { binding, page: 1, last: 0, seen: new Set() };
    const entry = this.active.get(cursor);
    if (!entry || entry.expires <= Date.now() || entry.position.binding !== binding)
      throw new AppError("Dataset continuation unavailable.", {
        statusCode: 410,
        code: "DATASET_CURSOR_INVALID",
      });
    return entry.position;
  }
  take(binding: string, cursor?: string | null): Position {
    const position = this.peek(binding, cursor);
    if (cursor) this.active.delete(cursor);
    return position;
  }
  advance(
    position: Position,
    native: string | null | undefined,
    last: number,
    metadata: string,
  ): string | null {
    if (position.metadata !== undefined && position.metadata !== metadata) invalidPage();
    if (!native) return null;
    const hash = keyHash(native);
    if (position.page >= maxPages || position.seen.has(hash)) invalidPage();
    for (const [key, entry] of this.active) {
      if (entry.expires > Date.now()) break;
      this.active.delete(key);
    }
    if (this.active.size >= capacity) throw tooManyRequests();
    position.seen.add(hash);
    const cursor = randomBytes(32).toString("base64url");
    this.active.set(cursor, {
      expires: Date.now() + ttl,
      position: { ...position, native, last, metadata, page: position.page + 1 },
    });
    return cursor;
  }
}
