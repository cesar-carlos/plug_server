import { createHash, randomUUID } from "node:crypto";
import { closeSync, openSync, writeSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { socketEvents } from "../../shared/constants/socket_events";
import { commandAuditEvents } from "../../shared/constants/command_audit";

const allowed = new Set<string>([
  ...Object.values(socketEvents),
  ...commandAuditEvents,
  "client_token.set",
  "client_token.cleared",
  "other",
]);
const uuid = z.uuid();
const rowSchema = z
  .object({
    id: uuid,
    createdAt: z.iso.datetime(),
    eventType: z
      .string()
      .max(120)
      .refine((name) => allowed.has(name)),
    direction: z.enum(["consumer_to_agent", "agent_to_consumer", "control"]).optional(),
    actorRole: z.enum(["agent", "client", "consumer", "user", "admin"]).optional(),
    actorUserId: uuid.optional(),
    conversationId: uuid.optional(),
    agentId: uuid.optional(),
    requestId: uuid.optional(),
    streamId: uuid.optional(),
    traceId: uuid.optional(),
  })
  .strict();
type Row = z.infer<typeof rowSchema>;
const maxStoredRows = 500;
const batchSchema = z.array(rowSchema).min(1).max(maxStoredRows);
type Input = {
  eventType: string;
  actorUserId?: string | null;
  actorRole?: string;
  direction?: string;
  conversationId?: string;
  agentId?: string;
  requestId?: string;
  streamId?: string;
  traceId?: string;
};
export type StoredAuditRow = Omit<Row, "createdAt"> & { createdAt: Date };
const uuidPattern = z.regexes.uuid();
const directions = new Set<string>(rowSchema.shape.direction.unwrap().options);
const roles = new Set<string>(rowSchema.shape.actorRole.unwrap().options);
const isDirection = (value: string): value is NonNullable<Row["direction"]> =>
  directions.has(value);
const isRole = (value: string): value is NonNullable<Row["actorRole"]> => roles.has(value);
let lastTimestamp = Number.NaN;
let lastIso = "";
const timestamp = (): string => {
  const now = Date.now();
  if (now !== lastTimestamp) {
    lastIso = new Date(now).toISOString();
    lastTimestamp = now;
  }
  return lastIso;
};
const safeRow = (input: Input): Row => {
  const row: Row = {
    id: randomUUID(),
    createdAt: timestamp(),
    eventType: allowed.has(input.eventType) ? input.eventType : "other",
  };
  for (const key of [
    "actorUserId",
    "conversationId",
    "agentId",
    "requestId",
    "streamId",
    "traceId",
  ] as const) {
    const value = input[key];
    if (typeof value === "string" && uuidPattern.test(value)) row[key] = value;
  }
  if (input.direction && isDirection(input.direction)) row.direction = input.direction;
  if (input.actorRole && isRole(input.actorRole)) row.actorRole = input.actorRole;
  return row;
};

interface Options {
  immediate?: boolean;
  directory: string;
  instance: string;
  maxFiles: number;
  maxBytes: number;
  maxQueue: number;
  batchSize: number;
  intervalMs: number;
  deliver: (rows: StoredAuditRow[]) => Promise<boolean>;
  overflow: (count: number) => void;
  diskError: () => void;
}

// One writer per instance directory. The disk writer never waits on a database call.
class SegmentWriteError extends Error {}
const pendingName = /^\d{13}-[a-f0-9-]{36}\.(json|tmp|wal)$/;
export class SocketAuditSpool {
  private active: { name: string; count: number; fd: number } | undefined;
  private readonly segmentRows: number;
  private confirmed: { name: string; offset: number } | undefined;
  private readonly directory: string;
  private readonly buffer: Row[] = [];
  private files: string[] | undefined;
  private badFiles = 0;
  private usedBytes = 0;
  get bytes(): number {
    return this.usedBytes;
  }
  get oldestSeconds(): number {
    const now = Date.now();
    const disk = this.files?.[0] ?? this.active?.name;
    const memory = this.buffer[0];
    return (
      Math.max(
        0,
        now -
          Math.min(
            disk ? Number(disk.slice(0, 13)) : now,
            memory ? Date.parse(memory.createdAt) : now,
          ),
      ) / 1000
    );
  }
  get quarantined(): number {
    return this.badFiles;
  }
  private timer: NodeJS.Timeout | undefined;
  private writing: Promise<void> | undefined;
  private sending: Promise<void> | undefined;
  private retryAt = 0;
  private diskRetryAt = 0;
  private closed = false;
  private rescan = false;
  constructor(private readonly options: Options) {
    // Reuse the descriptor across full database batches, never across a flush.
    const capacity = Math.min(maxStoredRows, options.maxQueue);
    this.segmentRows = Math.max(1, Math.floor(capacity / options.batchSize)) * options.batchSize;
    this.directory = join(
      options.directory,
      createHash("sha256").update(options.instance).digest("hex"),
    );
  }
  get queued(): number {
    return this.buffer.length;
  }
  get pendingFiles(): number {
    return (this.files?.length ?? 0) + Number(!!this.active);
  }
  start(): void {
    if (this.timer || this.closed) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.options.intervalMs);
    this.timer.unref();
  }
  stop(): void {
    this.closed = true;
    this.seal();
    clearInterval(this.timer);
    this.timer = undefined;
  }
  enqueue(input: Input): void {
    this.start();
    if (this.options.immediate) {
      if (performance.now() < this.diskRetryAt) return this.options.overflow(1);
      try {
        this.append(safeRow(input));
      } catch (error) {
        this.seal();
        this.rescan = true;
        this.onDiskError();
        if (!(error instanceof SegmentWriteError)) this.options.overflow(1);
      }
      return;
    }
    if (this.buffer.length >= this.options.maxQueue) {
      this.options.overflow(1);
      return;
    }
    this.buffer.push(safeRow(input));
  }
  enqueueMany(inputs: readonly Input[]): void {
    if (!this.options.immediate) {
      for (const input of inputs) this.enqueue(input);
      return;
    }
    this.start();
    let index = 0;
    while (index < inputs.length) {
      if (performance.now() < this.diskRetryAt) return this.options.overflow(inputs.length - index);
      try {
        this.scanImmediate();
        if (!this.active && this.pendingFiles + this.badFiles >= this.options.maxFiles)
          return this.options.overflow(inputs.length - index);
        const room = Math.min(
          96,
          this.options.batchSize,
          this.segmentRows - (this.active?.count ?? 0),
          this.options.maxQueue,
        );
        if (room < 1) return this.options.overflow(inputs.length - index);
        let data = "";
        let count = 0;
        let bytes = 0;
        let createdAt = "";
        while (index < inputs.length && count < room) {
          const row = safeRow(inputs[index++]!);
          const line = JSON.stringify(row) + "\n";
          const size = Buffer.byteLength(line);
          if (this.usedBytes + bytes + size > this.options.maxBytes) {
            this.options.overflow(1);
            continue;
          }
          if (count === 0) createdAt = row.createdAt;
          bytes += size;
          data += line;
          count++;
        }
        if (count) this.writeSegment(Buffer.from(data), createdAt, count);
      } catch {
        this.seal();
        this.rescan = true;
        this.onDiskError();
        if (index < inputs.length) this.options.overflow(inputs.length - index);
        return;
      }
    }
  }
  private seal(): void {
    const segment = this.active;
    if (!segment) return;
    this.active = undefined;
    this.files!.push(segment.name);
    try {
      closeSync(segment.fd);
    } catch {
      this.onDiskError();
    }
  }
  private scanImmediate(): void {
    if (this.files && !this.rescan) return;
    if (this.sending) throw new Error("Audit rescan pending");
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const info = lstatSync(this.directory);
    if (
      !info.isDirectory() ||
      (process.platform !== "win32" &&
        ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))
    )
      throw new Error("Unsafe audit directory");
    const names = readdirSync(this.directory).filter(
      (name) => name.endsWith(".bad") || pendingName.test(name),
    );
    this.usedBytes = names.reduce(
      (total, name) => total + lstatSync(join(this.directory, name)).size,
      0,
    );
    this.badFiles = names.filter((name) => name.endsWith(".bad")).length;
    this.files = names.filter((name) => pendingName.test(name)).sort();
    this.rescan = false;
  }
  // One synchronous write per admission, even when the segment spans several batches.
  private append(row: Row): void {
    this.scanImmediate();
    const encoded = Buffer.from(JSON.stringify(row) + "\n");
    if (
      (!this.active && this.pendingFiles + this.badFiles >= this.options.maxFiles) ||
      this.usedBytes + encoded.length > this.options.maxBytes
    )
      return this.options.overflow(1);
    this.writeSegment(encoded, row.createdAt, 1);
  }
  private writeSegment(encoded: Buffer, createdAt: string, count: number): void {
    let offset = 0;
    try {
      if (!this.active) {
        const name = Date.parse(createdAt) + "-" + randomUUID() + ".wal";
        const fd = openSync(join(this.directory, name), "wx", 0o600);
        this.active = { name, fd, count: 0 };
      }
      const segment = this.active;
      while (offset < encoded.length) {
        const written = writeSync(segment.fd, encoded, offset, encoded.length - offset);
        if (written <= 0) throw new Error("Incomplete audit journal write");
        offset += written;
        this.usedBytes += written;
      }
      segment.count += count;
      if (segment.count >= this.segmentRows || this.closed) this.seal();
    } catch (error) {
      let complete = 0;
      for (let i = 0; i < offset; i++) if (encoded[i] === 10) complete++;
      this.options.overflow(count - complete);
      throw new SegmentWriteError("Audit segment write failed", { cause: error });
    }
  }
  private async open(): Promise<string[]> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const info = await lstat(this.directory);
    if (
      !info.isDirectory() ||
      (process.platform !== "win32" &&
        ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))
    )
      throw new Error("Unsafe audit directory");
    const names = (await readdir(this.directory)).filter(
      (name) => name.endsWith(".bad") || pendingName.test(name),
    );
    let size = 0;
    for (const name of names) size += (await lstat(join(this.directory, name))).size;
    this.usedBytes = size;
    this.badFiles = names.filter((name) => name.endsWith(".bad")).length;
    return names.filter((name) => pendingName.test(name)).sort();
  }
  private async persist(): Promise<void> {
    if (this.rescan && this.sending) return;
    if (this.options.immediate) {
      this.scanImmediate();
      this.seal();
      return;
    }
    if (this.rescan || !this.files) this.files = await this.open();
    this.rescan = false;
    while (this.buffer.length) {
      if (this.files.length + this.badFiles >= this.options.maxFiles) {
        this.options.overflow(this.buffer.length);
        this.buffer.length = 0;
        return;
      }
      const batch = this.buffer.slice(0, this.options.batchSize);
      const data = JSON.stringify(batch);
      const bytes = Buffer.byteLength(data);
      if (this.usedBytes + bytes > this.options.maxBytes) {
        this.options.overflow(this.buffer.length);
        this.buffer.length = 0;
        return;
      }
      const name = Date.parse(batch[0]!.createdAt) + "-" + randomUUID() + ".json";
      const path = join(this.directory, name);
      const temporary = path.slice(0, -5) + ".tmp";
      try {
        await writeFile(temporary, data, { flag: "wx", mode: 0o600, flush: true });
        await rename(temporary, path);
      } catch (error) {
        // Rescan after I/O failure. An intact temporary file can safely be replayed by ID.
        this.rescan = true;
        throw error;
      }
      this.files.push(name);
      this.usedBytes += bytes;
      this.buffer.splice(0, batch.length);
    }
  }
  private async send(): Promise<void> {
    if (!this.files) return;
    while (!this.closed && this.files?.length) {
      const name = this.files[0]!;
      const path = join(this.directory, name);
      const info = await lstat(path);
      let rows: Row[];
      let torn = false;
      try {
        if (
          !info.isFile() ||
          info.size > 512 * 1024 ||
          info.nlink !== 1 ||
          (process.platform !== "win32" &&
            ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))
        )
          throw new RangeError("Unsafe audit batch");
        const data = await readFile(path, "utf8");
        if (name.endsWith(".wal")) {
          const lines = data.split("\n");
          torn = !!lines.pop();
          rows = batchSchema.parse(lines.map((line) => JSON.parse(line)));
        } else rows = batchSchema.parse(JSON.parse(data));
      } catch (error) {
        if (!(
          error instanceof RangeError ||
          error instanceof SyntaxError ||
          error instanceof z.ZodError
        ))
          throw error;
        await rename(path, path + ".bad");
        this.files?.shift();
        this.badFiles++;
        this.options.diskError();
        continue;
      }
      // Keep the entire file until all chunks are acknowledged. After restart
      // replay from zero with the original IDs and database deduplication.
      let offset = this.confirmed?.name === name ? this.confirmed.offset : 0;
      while (offset < rows.length) {
        if (this.closed) return;
        const chunk = rows.slice(offset, offset + this.options.batchSize);
        const ok = await this.options.deliver(
          chunk.map((row) => ({ ...row, createdAt: new Date(row.createdAt) })),
        );
        if (!ok) {
          this.retryAt = performance.now() + 30_000;
          return;
        }
        offset += chunk.length;
        this.confirmed = { name, offset };
      }
      this.confirmed = undefined;
      if (torn) {
        await rename(path, path + ".bad");
        this.files.shift();
        this.badFiles++;
        this.options.diskError();
        continue;
      }
      await unlink(path);
      this.usedBytes -= info.size;
      this.files?.shift();
    }
  }
  private async tick(): Promise<void> {
    if (performance.now() < this.diskRetryAt || this.writing) return;
    if (this.files && !this.rescan && !this.buffer.length && !this.pendingFiles) return;
    this.writing = this.persist()
      .catch(() => this.onDiskError())
      .finally(() => {
        this.writing = undefined;
      });
    await this.writing;
    if (
      !this.closed &&
      this.pendingFiles &&
      !this.sending &&
      performance.now() >= this.retryAt &&
      performance.now() >= this.diskRetryAt
    ) {
      this.sending = this.send()
        .catch(() => this.onDiskError())
        .finally(() => {
          this.sending = undefined;
        });
    }
  }
  private onDiskError(): void {
    this.diskRetryAt = performance.now() + 30_000;
    this.options.diskError();
  }
  async flush(): Promise<void> {
    await this.writing;
    await this.tick();
    if (!this.closed) await this.sending;
  }
}
