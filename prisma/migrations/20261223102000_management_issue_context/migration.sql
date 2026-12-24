-- Prior rows lack proof of the credentials used when they were issued.
-- Keep them readable for review and revocation but deny delegated use.
ALTER TABLE "management_grants"
  ADD COLUMN "issue_attempt_id" UUID,
  ADD COLUMN "issue_content_hash" VARCHAR(64),
  ADD COLUMN "credentials_at_issue" TIMESTAMPTZ(3),
  ADD COLUMN "binding_revision" INTEGER,
  ADD CONSTRAINT "management_grants_issue_context_check" CHECK (
    num_nonnulls("issue_attempt_id","issue_content_hash","credentials_at_issue","binding_revision") = 0 OR
    (num_nonnulls("issue_attempt_id","issue_content_hash","credentials_at_issue","binding_revision") = 4
      AND "binding_revision" > 0 AND "issue_content_hash" ~ '^[a-f0-9]{64}$')
  );
CREATE UNIQUE INDEX "management_grants_issue_attempt_id_key" ON "management_grants" ("issue_attempt_id");
