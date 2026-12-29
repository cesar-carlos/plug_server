export const shadowWarmups = 32;
export const shadowSamples = 96;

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
