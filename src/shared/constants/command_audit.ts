export const commandChannels = ["rest:command", "agents:command"] as const;
export const commandOutcomes = [
  "success",
  "rpc_error",
  "notification",
  "stream",
  "invalid",
  "denied",
  "limited",
  "offline",
  "unknown",
  "aborted",
  "failed",
] as const;

export type CommandChannel = (typeof commandChannels)[number];
export type CommandOutcome = (typeof commandOutcomes)[number];
export const commandAuditEvents = commandChannels.flatMap((channel) =>
  commandOutcomes.map((outcome) => `${channel}.${outcome}`),
);
