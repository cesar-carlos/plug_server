-- H02: bind approval codes to a request round and keep superseded tokens.
-- H01 unique (request_id) is replaced so an old link can be read without
-- touching a newer round. One live code per (request, round).

ALTER TABLE "client_agent_access_approval_tokens"
  ADD COLUMN "round_id" UUID;

UPDATE "client_agent_access_approval_tokens" AS token
SET "round_id" = request."round_id"
FROM "client_agent_access_requests" AS request
WHERE request.id = token.request_id
  AND token."round_id" IS NULL;

UPDATE "client_agent_access_approval_tokens"
SET "round_id" = gen_random_uuid()
WHERE "round_id" IS NULL;

ALTER TABLE "client_agent_access_approval_tokens"
  ALTER COLUMN "round_id" SET NOT NULL;

ALTER TABLE "client_agent_access_approval_tokens"
  DROP CONSTRAINT IF EXISTS "client_agent_access_approval_tokens_request_id_key";

CREATE UNIQUE INDEX "client_agent_access_approval_tokens_request_id_round_id_key"
  ON "client_agent_access_approval_tokens" ("request_id", "round_id");

CREATE INDEX "client_agent_access_approval_tokens_request_id_idx"
  ON "client_agent_access_approval_tokens" ("request_id");
