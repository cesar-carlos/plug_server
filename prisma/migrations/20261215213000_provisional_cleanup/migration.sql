ALTER TABLE "agent_identities"
  ADD COLUMN "provisional_hash" VARCHAR(64),
  ADD COLUMN "cleanup_id" TEXT,
  ADD COLUMN "cleanup_hash" VARCHAR(64);

CREATE TABLE "retired_agent_ids" (
  "agent_id" TEXT PRIMARY KEY,
  "retired_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- AFTER INSERT also fences an insert which waited on the previous row's deletion.
CREATE FUNCTION reject_retired_agent_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM retired_agent_ids WHERE agent_id = lower(NEW.agent_id)) THEN
    RAISE EXCEPTION 'Retired agent ID' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER prevent_retired_agent_reuse AFTER INSERT OR UPDATE OF agent_id ON agents
  FOR EACH ROW EXECUTE FUNCTION reject_retired_agent_id();
