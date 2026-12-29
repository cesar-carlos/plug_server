export const shadowWarmups = 64;
export const shadowSamples = 288;
export const blockSize = 16;

export function datasetStages(order: number[]): string[] {
  const blocks = (shadowWarmups + shadowSamples) / blockSize;
  return order.flatMap((profile) =>
    Array.from({ length: blocks + 1 }, (_, i) => "profile:" + (profile * (blocks + 1) + i)),
  );
}

export function verifyTurns(
  pair: Pair,
  turns: readonly { label: string; stage: string; completedAt?: string | undefined }[],
): void {
  const stages = datasetStages(pair.order);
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

// Rotate all profiles through every position. Only the process order changes within a pair.
export function datasetSchedule(): Pair[] {
  return [false, true, true, false].flatMap((reverse, index) => {
    const order = [0, 1, 2, 3].map((i) => (i + index) % 4);
    const control: Pair = { group: "control", reverse, order };
    const change: Pair = { group: "change", reverse, order };
    return reverse ? [change, control] : [control, change];
  });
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
