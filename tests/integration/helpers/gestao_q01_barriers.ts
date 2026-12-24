export const GESTAO_Q01_BARRIERS = [
  "afterExpiredSelection",
  "beforeSend",
  "atDecision",
  "beforeDelivery",
] as const;

export type GestaoQ01BarrierName = (typeof GESTAO_Q01_BARRIERS)[number];

interface BarrierState {
  enabled: boolean;
  waiters: Array<() => void>;
}

const empty = (): BarrierState => ({ enabled: false, waiters: [] });

/** Test-side pause points. H02 should call the same names around the real sweep. */
export class GestaoQ01Barriers {
  private readonly states = new Map<GestaoQ01BarrierName, BarrierState>(
    GESTAO_Q01_BARRIERS.map((name) => [name, empty()]),
  );

  enable(name: GestaoQ01BarrierName): void {
    this.state(name).enabled = true;
  }

  disable(name: GestaoQ01BarrierName): void {
    const state = this.state(name);
    state.enabled = false;
    this.release(name);
  }

  waitingCount(name: GestaoQ01BarrierName): number {
    return this.state(name).waiters.length;
  }

  async hold(name: GestaoQ01BarrierName): Promise<void> {
    const state = this.state(name);
    if (!state.enabled) {
      return;
    }
    await new Promise<void>((resolve) => {
      state.waiters.push(resolve);
    });
  }

  release(name: GestaoQ01BarrierName): void {
    const state = this.state(name);
    const waiters = state.waiters.splice(0, state.waiters.length);
    for (const resume of waiters) {
      resume();
    }
  }

  private state(name: GestaoQ01BarrierName): BarrierState {
    const current = this.states.get(name);
    if (!current) {
      throw new Error(`Unknown Q01 barrier: ${name}`);
    }
    return current;
  }
}
