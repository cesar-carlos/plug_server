import { expect, it } from "vitest";
import { datasetSchedule, validateTemplate } from "../../performance/dataset_bench_schedule";
it("pairs identical sources and candidates with balanced orders and positions", () => {
  const schedule = datasetSchedule().slice(0, 8);
  expect(schedule).toHaveLength(8);
  for (const group of ["control", "change"]) {
    const pairs = schedule.filter((p) => p.group === group);
    expect(pairs.map((p) => p.reverse)).toEqual([false, true, true, false]);
    for (let i = 0; i < 4; i++) expect(pairs.map((p) => p.order[i]).sort()).toEqual([0, 1, 2, 3]);
  }
});
it("requires the dedicated disposable template and an explicit opt-in", () => {
  const url = "postgresql://127.0.0.1:5432/datasets_test";
  expect(validateTemplate(url, "test", "true").pathname).toBe("/datasets_test");
  for (const value of [
    url + "?schema=x",
    url + "2",
    url.replace("127.0.0.1", "remote.invalid"),
    url.replace("datasets_test", "other_test"),
  ])
    expect(() => validateTemplate(value, "test", "true")).toThrow();
  expect(() => validateTemplate(url, "production", "true")).toThrow();
  expect(() => validateTemplate(url, "test", undefined)).toThrow();
});
