-- H01: authority fence, reactivation history, request rounds, attempts, grants.
-- Additive only. Existing blocked rows keep blocked_from_status NULL (ambiguous → refuse reactivation).

ALTER TABLE "users"
  ADD COLUMN "authority_version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "blocked_from_status" "UserStatus";

ALTER TABLE "users"
  ADD CONSTRAINT "users_authority_version_positive" CHECK ("authority_version" >= 1);

ALTER TABLE "clients"
  ADD COLUMN "authority_version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "blocked_from_status" "ClientStatus";

ALTER TABLE "clients"
  ADD CONSTRAINT "clients_authority_version_positive" CHECK ("authority_version" >= 1);

ALTER TABLE "client_agent_access_requests"
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "round_id" UUID NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN "public_ref" UUID NOT NULL DEFAULT gen_random_uuid();

ALTER TABLE "client_agent_access_requests"
  ADD CONSTRAINT "client_agent_access_requests_revision_positive" CHECK ("revision" >= 1);

CREATE UNIQUE INDEX "client_agent_access_requests_round_id_key"
  ON "client_agent_access_requests" ("round_id");

CREATE UNIQUE INDEX "client_agent_access_requests_public_ref_key"
  ON "client_agent_access_requests" ("public_ref");

CREATE TYPE "ManagementPrincipalType" AS ENUM ('user', 'client');
CREATE TYPE "ManagementGrantProfile" AS ENUM ('client', 'owner', 'admin');
CREATE TYPE "AccountStatusRevisionReason" AS ENUM ('block', 'reactivate', 'role_change');

CREATE TABLE "account_status_revisions" (
  "id" TEXT PRIMARY KEY,
  "principal_type" "ManagementPrincipalType" NOT NULL,
  "user_id" TEXT,
  "client_id" TEXT,
  "from_status" VARCHAR(16) NOT NULL,
  "to_status" VARCHAR(16) NOT NULL,
  "blocked_from_status" VARCHAR(16),
  "authority_version" INTEGER NOT NULL,
  "actor_user_id" TEXT,
  "reason" "AccountStatusRevisionReason" NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "account_status_revisions_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "account_status_revisions_client_id_fkey"
    FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "account_status_revisions_principal_chk" CHECK (
    (
      "principal_type" = 'user'
      AND "user_id" IS NOT NULL
      AND "client_id" IS NULL
    )
    OR (
      "principal_type" = 'client'
      AND "client_id" IS NOT NULL
      AND "user_id" IS NULL
    )
  ),
  CONSTRAINT "account_status_revisions_authority_version_positive" CHECK ("authority_version" >= 1)
);

CREATE INDEX "account_status_revisions_principal_type_user_id_created_at_idx"
  ON "account_status_revisions" ("principal_type", "user_id", "created_at");
CREATE INDEX "account_status_revisions_principal_type_client_id_created_at_idx"
  ON "account_status_revisions" ("principal_type", "client_id", "created_at");
CREATE INDEX "account_status_revisions_created_at_idx"
  ON "account_status_revisions" ("created_at");

CREATE TABLE "management_attempts" (
  "id" UUID PRIMARY KEY,
  "principal_type" "ManagementPrincipalType" NOT NULL,
  "user_id" TEXT,
  "client_id" TEXT,
  "action" VARCHAR(64) NOT NULL,
  "target_type" VARCHAR(32) NOT NULL,
  "target_id" VARCHAR(64),
  "request_id" TEXT,
  "expected_revision" INTEGER,
  "content_hash" VARCHAR(64) NOT NULL,
  "status" VARCHAR(32) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMPTZ(3),
  CONSTRAINT "management_attempts_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "management_attempts_client_id_fkey"
    FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "management_attempts_principal_chk" CHECK (
    (
      "principal_type" = 'user'
      AND "user_id" IS NOT NULL
      AND "client_id" IS NULL
    )
    OR (
      "principal_type" = 'client'
      AND "client_id" IS NOT NULL
      AND "user_id" IS NULL
    )
  ),
  CONSTRAINT "management_attempts_content_hash_chk" CHECK ("content_hash" ~ '^[a-f0-9]{64}$')
);

CREATE INDEX "management_attempts_principal_type_user_id_action_created_at_idx"
  ON "management_attempts" ("principal_type", "user_id", "action", "created_at");
CREATE INDEX "management_attempts_principal_type_client_id_action_created_at_idx"
  ON "management_attempts" ("principal_type", "client_id", "action", "created_at");
CREATE INDEX "management_attempts_expires_at_idx"
  ON "management_attempts" ("expires_at");
-- One pending intention per actor, action, target and content (H02 first insert).
CREATE UNIQUE INDEX "management_attempts_pending_actor_action_target_content_key"
  ON "management_attempts" (
    "principal_type",
    COALESCE("user_id", '00000000-0000-0000-0000-000000000000'),
    COALESCE("client_id", '00000000-0000-0000-0000-000000000000'),
    "action",
    "target_type",
    COALESCE("target_id", ''),
    "content_hash"
  )
  WHERE "status" = 'pending';

CREATE TABLE "management_notification_intents" (
  "id" TEXT PRIMARY KEY,
  "transition_key" VARCHAR(256) NOT NULL,
  "request_id" TEXT,
  "round_id" UUID,
  "from_status" VARCHAR(16),
  "to_status" VARCHAR(16) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMPTZ(3),
  CONSTRAINT "management_notification_intents_request_id_fkey"
    FOREIGN KEY ("request_id") REFERENCES "client_agent_access_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "management_notification_intents_transition_key_key"
  ON "management_notification_intents" ("transition_key");
CREATE INDEX "management_notification_intents_expires_at_idx"
  ON "management_notification_intents" ("expires_at");
CREATE INDEX "management_notification_intents_request_id_idx"
  ON "management_notification_intents" ("request_id");

CREATE TABLE "management_grants" (
  "id" TEXT PRIMARY KEY,
  "principal_type" "ManagementPrincipalType" NOT NULL,
  "user_id" TEXT,
  "client_id" TEXT,
  "profile" "ManagementGrantProfile" NOT NULL,
  "origin" VARCHAR(256) NOT NULL,
  "proof_hash" VARCHAR(64) NOT NULL,
  "actions" JSONB NOT NULL,
  "agent_ids" JSONB,
  "persona_id" VARCHAR(64),
  "authority_version_at_issue" INTEGER NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "revoked_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "management_grants_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "management_grants_client_id_fkey"
    FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "management_grants_principal_chk" CHECK (
    (
      "principal_type" = 'user'
      AND "user_id" IS NOT NULL
      AND "client_id" IS NULL
    )
    OR (
      "principal_type" = 'client'
      AND "client_id" IS NOT NULL
      AND "user_id" IS NULL
    )
  ),
  CONSTRAINT "management_grants_proof_hash_chk" CHECK ("proof_hash" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "management_grants_authority_version_positive" CHECK ("authority_version_at_issue" >= 1)
);

CREATE INDEX "management_grants_principal_type_user_id_idx"
  ON "management_grants" ("principal_type", "user_id");
CREATE INDEX "management_grants_principal_type_client_id_idx"
  ON "management_grants" ("principal_type", "client_id");
CREATE INDEX "management_grants_expires_at_idx"
  ON "management_grants" ("expires_at");
CREATE INDEX "management_grants_revoked_at_idx"
  ON "management_grants" ("revoked_at");
CREATE INDEX "management_grants_proof_hash_idx"
  ON "management_grants" ("proof_hash");
-- Active grant proof is unique per principal. Revocation frees the proof for a new grant.
CREATE UNIQUE INDEX "management_grants_active_principal_proof_key"
  ON "management_grants" (
    "principal_type",
    COALESCE("user_id", '00000000-0000-0000-0000-000000000000'),
    COALESCE("client_id", '00000000-0000-0000-0000-000000000000'),
    "proof_hash"
  )
  WHERE "revoked_at" IS NULL;

CREATE TABLE "management_grant_revocations" (
  "id" TEXT PRIMARY KEY,
  "grant_id" TEXT NOT NULL UNIQUE,
  "actor_user_id" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "management_grant_revocations_grant_id_fkey"
    FOREIGN KEY ("grant_id") REFERENCES "management_grants"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
