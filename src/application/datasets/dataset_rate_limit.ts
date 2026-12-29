import { AppError } from "../../shared/errors/app_error";
import { isRecord } from "../../shared/utils/rpc_types";

// Leave 20% of the agent's 1,200 RPCs/minute for traffic outside Datasets.
const maxPages = 960;
const windowMs = 60_000;
const legacyDelayMs = 61_000;

export class DatasetThrottle extends AppError {
  constructor(readonly waitMs: number) {
    super("Dataset read rate limited.", {
      statusCode: 429,
      code: "TOO_MANY_REQUESTS",
      details: { retry_after_ms: waitMs },
    });
  }
}

export class AgentThrottle extends DatasetThrottle {
  constructor(data: unknown) {
    const hint = isRecord(data) ? data.retry_after_ms : undefined;
    super(
      typeof hint === "number" && Number.isInteger(hint) && hint > 0 && hint <= windowMs + 1
        ? hint
        : legacyDelayMs,
    );
  }
}

interface Budget {
  readonly timestamps: number[];
  blockedUntil: number;
}

/** Local agent session affinity. All credentials and datasets share this budget. */
export class DatasetRateLimit {
  private readonly agents = new Map<string, Budget>();
  private sweepAt = 0;

  private budget(agentId: string, now: number): Budget {
    if (now >= this.sweepAt) {
      for (const [id, state] of this.agents) {
        if (state.blockedUntil <= now && (state.timestamps.at(-1) ?? 0) < now - windowMs)
          this.agents.delete(id);
      }
      this.sweepAt = now + windowMs;
    }
    const existing = this.agents.get(agentId);
    if (existing) return existing;
    const state: Budget = { timestamps: [], blockedUntil: 0 };
    this.agents.set(agentId, state);
    return state;
  }

  pause(agentId: string, waitMs: number): void {
    const now = Date.now();
    const state = this.budget(agentId, now);
    state.blockedUntil = Math.max(state.blockedUntil, now + waitMs);
  }

  check(agentId: string): void {
    const now = Date.now();
    const state = this.agents.get(agentId);
    if (!state) return;
    const times = state.timestamps;
    while (times[0] !== undefined && times[0] < now - windowMs) times.shift();
    const freeAt = times.length >= maxPages && times[0] !== undefined ? times[0] + windowMs + 1 : 0;
    const wait = Math.max(freeAt, state.blockedUntil) - now;
    if (wait > 0) throw new DatasetThrottle(wait);
  }

  admit(agentId: string, consume: () => void): void {
    this.check(agentId);
    consume();
    const now = Date.now();
    this.budget(agentId, now).timestamps.push(now);
  }
}
