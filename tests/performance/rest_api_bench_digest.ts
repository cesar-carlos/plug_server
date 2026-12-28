import { createHash } from "node:crypto";

// JSON escapes embedded newlines. Frame each normalized iteration independently,
// retaining no response body or personal fields in the report.
export class RestResponseDigest {
  private readonly hash = createHash("sha256");
  add(normalized: unknown): void {
    this.hash.update(JSON.stringify(normalized)).update("\n");
  }
  finish(): string {
    return this.hash.digest("hex");
  }
}

// Idempotency keys advance between blocks. Compare their ordered sequence.
export const blockDigest = (blocks: readonly { readonly responseDigest: string }[]): string =>
  createHash("sha256")
    .update(JSON.stringify(blocks.map((b) => b.responseDigest)))
    .digest("hex");
