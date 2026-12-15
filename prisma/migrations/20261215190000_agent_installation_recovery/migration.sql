ALTER TABLE "agent_identities"
  ADD COLUMN "installation_version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "installation_id" UUID,
  ADD COLUMN "installation_hash" VARCHAR(64),
  ADD COLUMN "session_lease" UUID,
  ADD COLUMN "session_until" TIMESTAMPTZ(3),
  ADD CONSTRAINT "agent_installation_complete" CHECK (
    ("installation_version" = 0 AND "installation_id" IS NULL AND "installation_hash" IS NULL)
    OR ("installation_version" > 0 AND "installation_id" IS NOT NULL AND "installation_hash" IS NOT NULL)
  );
