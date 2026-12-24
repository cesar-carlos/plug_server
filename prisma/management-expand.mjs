// Expand an existing pre-H01 database. Each backfill batch commits independently.
const request = "client_agent_access_requests";
const token = "client_agent_access_approval_tokens";
const marker = "_hub_management_expansion";
async function fill(db, table, columns, assignment) {
  let cursor = null;
  const missing = columns.map((name) => name + " IS NULL").join(" OR ");
  for (;;) {
    const result = await db.query(
      `WITH batch AS (
    SELECT id FROM ${table} WHERE ($1::text IS NULL OR id > $1) AND (${missing})
    ORDER BY id LIMIT 250 FOR UPDATE
   ), changed AS (
    UPDATE ${table} t SET ${assignment} FROM batch WHERE t.id=batch.id RETURNING t.id
   ) SELECT max(id) AS cursor FROM changed`,
      [cursor],
    );
    cursor = result.rows[0].cursor;
    if (cursor === null) break;
  }
}
async function enforce(db, table, column) {
  const name = table + "_" + column + "_expand_nn";
  const { rows } = await db.query(
    "SELECT attnotnull FROM pg_attribute WHERE attrelid=$1::regclass AND attname=$2",
    [table, column],
  );
  if (rows[0].attnotnull) return;
  const found = await db.query(
    "SELECT 1 FROM pg_constraint WHERE conrelid=$1::regclass AND conname=$2",
    [table, name],
  );
  if (!found.rowCount)
    await db.query(
      `ALTER TABLE ${table} ADD CONSTRAINT ${name} CHECK (${column} IS NOT NULL) NOT VALID`,
    );
  await db.query(`ALTER TABLE ${table} VALIDATE CONSTRAINT ${name}`);
  await db.query(`BEGIN; ALTER TABLE ${table} ALTER COLUMN ${column} SET NOT NULL;
 ALTER TABLE ${table} DROP CONSTRAINT ${name}; COMMIT`);
}
async function index(db, table, columns, unique = true) {
  const name = table + "_" + columns.join("_") + (unique ? "_key" : "_idx");
  const definition =
    (unique ? "UNIQUE " : "") +
    "INDEX " +
    name +
    " ON public." +
    table +
    " USING btree (" +
    columns.join(", ") +
    ")";
  const read = async () =>
    (
      await db.query(
        "SELECT indisvalid,pg_get_indexdef(indexrelid) AS def FROM pg_index WHERE indexrelid=to_regclass($1)",
        [name],
      )
    ).rows[0];
  const prior = await read();
  if (prior && !prior.indisvalid && prior.def === "CREATE " + definition)
    await db.query("DROP INDEX CONCURRENTLY " + name);
  await db.query(
    `CREATE ${unique ? "UNIQUE " : ""}INDEX CONCURRENTLY IF NOT EXISTS ${name} ON ${table} (${columns.join(",")})`,
  );
  const row = await read();
  if (!row?.indisvalid || row.def !== "CREATE " + definition)
    throw new Error("INVALID_EXPANSION_INDEX");
}
export async function expand(db, h01, resume) {
  const tail = h01.indexOf('CREATE TYPE "ManagementPrincipalType"');
  if (tail < 0) throw new Error("INVALID_H01");
  if (!resume) {
    await db.query(`BEGIN;
 SET LOCAL statement_timeout='2s';
 LOCK TABLE users, clients, ${request}, ${token} IN ACCESS EXCLUSIVE MODE NOWAIT;
 CREATE TABLE ${marker} (version integer PRIMARY KEY);
 INSERT INTO ${marker} VALUES (1);
 ALTER TABLE users ADD COLUMN authority_version INTEGER NOT NULL DEFAULT 1, ADD COLUMN blocked_from_status "UserStatus",
 ADD CONSTRAINT users_authority_version_positive CHECK(authority_version>=1) NOT VALID;
 ALTER TABLE clients ADD COLUMN authority_version INTEGER NOT NULL DEFAULT 1, ADD COLUMN blocked_from_status "ClientStatus",
 ADD CONSTRAINT clients_authority_version_positive CHECK(authority_version>=1) NOT VALID;
 ALTER TABLE ${request} ADD COLUMN revision INTEGER NOT NULL DEFAULT 1, ADD COLUMN round_id UUID, ADD COLUMN public_ref UUID,
 ADD CONSTRAINT client_agent_access_requests_revision_positive CHECK(revision>=1) NOT VALID;
 ALTER TABLE ${request} ALTER COLUMN round_id SET DEFAULT gen_random_uuid(), ALTER COLUMN public_ref SET DEFAULT gen_random_uuid();
 ALTER TABLE ${token} ADD COLUMN round_id UUID;
 CREATE FUNCTION public.hub_legacy_token_round() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
 BEGIN
   IF NEW.round_id IS NULL THEN
     UPDATE public.client_agent_access_requests SET round_id=gen_random_uuid() WHERE id=NEW.request_id AND round_id IS NULL;
     SELECT round_id INTO STRICT NEW.round_id FROM public.client_agent_access_requests WHERE id=NEW.request_id;
   END IF;
   RETURN NEW;
 END $$;
 CREATE TRIGGER hub_legacy_token_round BEFORE INSERT OR UPDATE ON ${token} FOR EACH ROW EXECUTE FUNCTION public.hub_legacy_token_round();
 ${h01.slice(tail)}
 COMMIT`);
  }
  const markerState = await db.query("SELECT version FROM " + marker);
  if (markerState.rows[0]?.version !== 1) throw new Error("INVALID_EXPANSION");
  await fill(
    db,
    request,
    ["round_id", "public_ref"],
    "round_id=COALESCE(t.round_id,gen_random_uuid()),public_ref=COALESCE(t.public_ref,gen_random_uuid())",
  );
  await fill(
    db,
    token,
    ["round_id"],
    "round_id=(SELECT round_id FROM client_agent_access_requests WHERE id=t.request_id)",
  );
  for (const [table, column] of [
    ["users", "authority_version"],
    ["clients", "authority_version"],
    [request, "revision"],
  ]) {
    await db.query(`ALTER TABLE ${table} VALIDATE CONSTRAINT ${table}_${column}_positive`);
  }
  await enforce(db, request, "round_id");
  await enforce(db, request, "public_ref");
  await enforce(db, token, "round_id");
  await index(db, request, ["round_id"]);
  await index(db, request, ["public_ref"]);
  await index(db, token, ["request_id", "round_id"]);
  await index(db, token, ["request_id"], false);
}
