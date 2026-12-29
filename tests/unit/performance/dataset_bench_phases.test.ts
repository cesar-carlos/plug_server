import { expect, it } from "vitest";
import { pagePhases } from "../../performance/dataset_bench_phases";

const spans = [
  { start: 1, end: 3, pg: 1 },
  { start: 4, end: 6, pg: 1 },
  { start: 11, end: 12, pg: 0.8 },
];
it("separates the three grant checks, PG pool time and the agent round trip on each page", () => {
  expect(pagePhases(0, 15, spans, 8)).toEqual({
    page: 15,
    initial: 2,
    before: 2,
    after: 1,
    postgres: 2.8,
    outbound: 2,
    inbound: 3,
  });
});
it("refuses missing or overlapping grant checks and invalid agent boundaries", () => {
  for (const input of [
    [],
    spans.slice(1),
    [...spans, ...spans],
    [...spans.slice(0, 2), { start: 5, end: 10, pg: 2 }],
    spans.map((s) => ({ ...s, pg: 3 })),
  ])
    expect(() => pagePhases(0, 15, input, 8)).toThrow();
  for (const agent of [0, 12, NaN]) expect(() => pagePhases(0, 15, spans, agent)).toThrow();
});
