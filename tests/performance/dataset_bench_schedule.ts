import { datasetProfiles } from "./dataset_bench_report";

export const shadowWarmups = 64;
export const shadowSamples = 288;
// Prime the four agents once per diagnostic process. Including the subsequent
// warmup and samples this uses 864 pages per agent, below the 960-page budget.
export const preparationSamples = 80;
type Mode = "gate" | "diagnostic";

export function blockSize(mode: Mode): number {
  return mode === "diagnostic" ? 4 : 16;
}

export function datasetStages(order: number[], mode: Mode = "gate"): string[] {
  const blocks = (shadowWarmups + shadowSamples) / blockSize(mode);
  const timed = order.flatMap((profile) =>
    Array.from({ length: blocks + 1 }, (_, i) => "profile:" + (profile * (blocks + 1) + i)),
  );
  if (mode === "gate") return timed;
  const preparation = datasetProfiles.length * (preparationSamples / blockSize(mode) + 1);
  return [...Array.from({ length: preparation }, (_, i) => "prime:" + i), ...timed];
}

export function verifyTurns(
  pair: Pair,
  turns: readonly { label: string; stage: string; completedAt?: string | undefined }[],
  mode: Mode = "gate",
): void {
  const stages = datasetStages(pair.order, mode);
  if (
    turns.length !== 2 * stages.length ||
    turns.some((turn, i) => {
      const stage = Math.floor(i / 2);
      const firstBase = Boolean(stage % 2) === pair.reverse;
      const expected = firstBase === (i % 2 === 0) ? "base" : "head";
      return turn.stage !== stages[stage] || turn.label !== expected || !turn.completedAt;
    })
  )
    throw new Error("Missing or unexpected dataset measurement turns");
}

interface Pair {
  group: "control" | "change";
  reverse: boolean;
  order: number[];
}

// Fix both panels before collecting any samples. Mirror time and starting
// side so every position gets a fresh process pair with opposite priority.
export function datasetSchedule(): Pair[] {
  const panel = [false, true, true, false].flatMap((reverse, index) => {
    const order = [0, 1, 2, 3].map((i) => (i + index) % 4);
    const control: Pair = { group: "control", reverse, order };
    const change: Pair = { group: "change", reverse, order };
    return reverse ? [change, control] : [control, change];
  });
  return [
    ...panel,
    ...panel
      .slice()
      .reverse()
      .map((p) => ({ ...p, reverse: !p.reverse })),
  ];
}

export function measurementPairs(official: boolean, schedule = datasetSchedule()): Pair[] {
  return official ? schedule.slice(0, 8).filter((p) => p.group === "change") : schedule;
}

export function validateTemplate(
  raw: string,
  mode: string | undefined,
  optIn: string | undefined,
): URL {
  const url = new URL(raw);
  if (
    mode !== "test" ||
    optIn !== "true" ||
    url.hostname !== "127.0.0.1" ||
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.pathname !== "/datasets_test" ||
    url.search ||
    url.hash
  )
    throw new Error("Expected explicitly isolated loopback datasets_test template");
  return url;
}
