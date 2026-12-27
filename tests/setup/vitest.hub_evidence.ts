import { beforeEach } from "vitest";

// Vitest serializes task metadata with the assertion that actually ran.
beforeEach(({ task }) => {
  const stage = process.env.HUB_EVIDENCE_STAGE;
  if (!stage) return;
  Object.assign(task.meta, {
    hubEvidence: {
      stage,
      sha: process.env.GITHUB_SHA,
      run: process.env.GITHUB_RUN_ID,
      attempt: process.env.GITHUB_RUN_ATTEMPT,
      job: process.env.GITHUB_JOB,
    },
  });
});
