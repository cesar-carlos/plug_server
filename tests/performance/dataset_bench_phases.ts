import { z } from "zod";

interface GrantCheck {
  start: number;
  end: number;
  pg: number;
}
const time = z.number().finite().nonnegative();
export const pageSchema = z
  .strictObject({
    page: time.positive(),
    initial: time,
    before: time,
    after: time,
    postgres: time.positive(),
    outbound: time,
    inbound: time,
  })
  .refine((p) => {
    const auth = p.initial + p.before + p.after;
    return p.postgres <= auth + 1e-8 && auth + p.outbound + p.inbound <= p.page + 1e-8;
  });
export type PagePhases = z.infer<typeof pageSchema>;

export function pagePhases(
  start: number,
  end: number,
  checks: GrantCheck[],
  agent: number,
): PagePhases {
  const [initial, before, after] = checks;
  if (
    checks.length !== 3 ||
    !initial ||
    !before ||
    !after ||
    !(
      start <= initial.start &&
      initial.end <= before.start &&
      before.end <= agent &&
      agent <= after.start &&
      after.end <= end
    ) ||
    checks.some((c) => !(c.pg > 0 && c.pg <= c.end - c.start))
  )
    throw new Error("Invalid authorization or transport timeline");
  return {
    page: end - start,
    initial: initial.end - initial.start,
    before: before.end - before.start,
    after: after.end - after.start,
    postgres: initial.pg + before.pg + after.pg,
    outbound: agent - before.end,
    inbound: after.start - agent,
  };
}
