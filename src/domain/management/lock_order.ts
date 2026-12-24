/**
 * Lock order for H02/H03 writers. Always acquire in this sequence inside a
 * transaction to avoid deadlocks across request, grant and notification rows.
 */
export const MANAGEMENT_LOCK_ORDER = [
  "user",
  "client",
  "agent_identity",
  "access_request",
  "client_agent_access",
  "management_attempt",
  "management_notification_intent",
  "management_grant",
  "account_status_revision",
] as const;

export type ManagementLockTarget = (typeof MANAGEMENT_LOCK_ORDER)[number];
