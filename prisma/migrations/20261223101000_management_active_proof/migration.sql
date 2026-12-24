-- Lookup is by proof only. Prevent two distinct active principals from
-- claiming the same proof, including across concurrent issue transactions.
CREATE UNIQUE INDEX "management_grants_active_proof_key"
  ON "management_grants" ("proof_hash") WHERE "revoked_at" IS NULL;
