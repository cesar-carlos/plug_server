/** Public metadata only. Never copy command contents or native errors into the response. */
export const commandOutcomeUnknown = Object.freeze({
  commandDispatched: true,
  outcomeUnknown: true,
});

export const sqlOutcomeUnknown = Object.freeze({
  retryable: false,
  outcome_unknown: true,
});

export const actionOutcomeUnknown = Object.freeze({
  retryable: false,
  outcome_unknown: true,
  phase: "await_response",
  origin: "hub",
  recovery: "reconcile_execution",
});
