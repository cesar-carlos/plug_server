import { readFileSync } from "node:fs";
import { readRestBenchCpuAffinity } from "./rest_api_bench_coordination";

// Linux exposes CPU lists as comma-separated numbers and inclusive ranges.
function cpuList(raw: string): number[] {
  const cpus: number[] = [];
  for (const part of raw.split(",")) {
    if (!/^\d+(?:-\d+)?$/.test(part)) throw new Error("Invalid CPU affinity");
    const [first, last = first] = part.split("-").map(Number);
    if (
      first === undefined ||
      last === undefined ||
      first > last ||
      last > 65535 ||
      first <= (cpus.at(-1) ?? -1)
    )
      throw new Error("Invalid CPU range");
    for (let i = first; i <= last; i++) cpus.push(i);
  }
  return cpus;
}

export function chooseDatabaseCpu(allowed: string, siblings: string): string {
  const [worker, ...others] = cpuList(allowed);
  const sameCore = new Set(cpuList(siblings));
  if (worker === undefined || !sameCore.has(worker) || !others.length)
    throw new Error("Expected distinct logical CPUs for Node and PostgreSQL");
  return String(others.find((cpu) => !sameCore.has(cpu)) ?? others[0]);
}

export function preferredDatabaseCpu(): string {
  const allowed = readRestBenchCpuAffinity();
  const worker = cpuList(allowed)[0];
  const siblings = readFileSync(
    `/sys/devices/system/cpu/cpu${worker}/topology/thread_siblings_list`,
    "utf8",
  ).trim();
  return chooseDatabaseCpu(allowed, siblings);
}
