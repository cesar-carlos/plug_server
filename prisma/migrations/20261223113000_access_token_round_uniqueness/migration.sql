-- H02 dropped a constraint but the original key was a standalone unique index.
-- Existing installations must first drain legacy ON CONFLICT(request_id) writers.
DROP INDEX CONCURRENTLY IF EXISTS "client_agent_access_approval_tokens_request_id_key";
