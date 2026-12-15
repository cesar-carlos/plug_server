import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { socketEvents } from "../../shared/constants/socket_events";

const allowed = new Set<string>([
  ...Object.values(socketEvents),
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
const batchSchema = z.array(rowSchema).min(1).max(500);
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
const safeRow = (input: Input): Row => {
  const row: Row = {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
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
    if (value && uuid.safeParse(value).success) row[key] = value;
  }
  const direction = rowSchema.shape.direction.safeParse(input.direction);
  if (direction.success && direction.data) row.direction = direction.data;
  const role = rowSchema.shape.actorRole.safeParse(input.actorRole);
  if (role.success && role.data) row.actorRole = role.data;
  return row;
};

interface Options {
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
export class SocketAuditSpool {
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
    const disk = this.files?.[0];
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
    this.directory = join(
      options.directory,
      createHash("sha256").update(options.instance).digest("hex"),
    );
  }
  get queued(): number {
    return this.buffer.length;
  }
  get pendingFiles(): number {
    return this.files?.length ?? 0;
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
    clearInterval(this.timer);
    this.timer = undefined;
  }
  enqueue(input: Input): void {
    this.start();
    if (this.buffer.length >= this.options.maxQueue) {
      this.options.overflow(1);
      return;
    }
    this.buffer.push(safeRow(input));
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
      (name) => name.endsWith(".bad") || /^\d{13}-[a-f0-9-]{36}\.(json|tmp)$/.test(name),
    );
    let size = 0;
    for (const name of names) size += (await lstat(join(this.directory, name))).size;
    this.usedBytes = size;
    this.badFiles = names.filter((name) => name.endsWith(".bad")).length;
    return names.filter((name) => /^\d{13}-[a-f0-9-]{36}\.(json|tmp)$/.test(name)).sort();
  }
  private async persist(): Promise<void> {
    if (this.rescan && this.sending) return;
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
    while (this.files?.length) {
      const name = this.files[0]!;
      const path = join(this.directory, name);
      const info = await lstat(path);
      let rows: Row[];
      try {
        if (
          !info.isFile() ||
          info.size > 512 * 1024 ||
          info.nlink !== 1 ||
          (process.platform !== "win32" &&
            ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))
        )
          throw new RangeError("Unsafe audit batch");
        rows = batchSchema.parse(JSON.parse(await readFile(path, "utf8")));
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
      const ok = await this.options.deliver(
        rows.map((row) => ({ ...row, createdAt: new Date(row.createdAt) })),
      );
      if (!ok) {
        this.retryAt = performance.now() + 30_000;
        return;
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
