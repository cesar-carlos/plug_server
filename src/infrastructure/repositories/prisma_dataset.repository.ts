import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { DirectoryActor } from "../../domain/ports/admin_directory.port";
import {
  channels,
  templates,
  type CredentialChange,
  type DatasetChange,
  type DatasetRepository,
  type DatasetTarget,
  type DatasetState,
  type ReadGrant,
  type IssuedKey,
} from "../../domain/ports/dataset.port";
import { conflict, forbidden, notFound, unauthorized } from "../../shared/errors/http_errors";
import { getPrismaPool } from "../database/prisma/client";
import { withAuthority } from "./prisma_admin_directory.repository";

type Tx = Prisma.TransactionClient;
type GrantRow = ReadGrant | (Pick<ReadGrant, "clientId" | "channel"> & { datasetId: null });
const grantLimit = 1000;
const targetPlan = "plug_server_dataset_target_v1";
const unnamedPools = new WeakSet<Awaited<ReturnType<typeof getPrismaPool>>>();

async function readGrants(sql: Prisma.Sql, scoped: boolean): Promise<GrantRow[]> {
  // Only the query plan is reusable. Each check gets a new snapshot and parameters.
  const pool = await getPrismaPool();
  if (scoped && !unnamedPools.has(pool)) {
    try {
      const result = await pool.query<GrantRow>({
        name: targetPlan,
        text: sql.text,
        values: sql.values,
      });
      return result.rows;
    } catch (error) {
      // A transaction pooler can lose or conflict with the named plan. Fall back
      // only for this local authorization SELECT, never repeat an agent command.
      if (!(
        error instanceof Error &&
        "code" in error &&
        (error.code === "26000" || error.code === "42P05")
      ))
        throw error;
      unnamedPools.add(pool);
    }
  }
  return (await pool.query<GrantRow>(sql.text, sql.values)).rows;
}

const where = (agentId: string, datasetId: string): Prisma.DatasetWhereUniqueInput => ({
  agentId_id: { agentId, id: datasetId },
});
async function state(tx: Tx, agentId: string, datasetId: string): Promise<DatasetState> {
  const row = await tx.dataset.findUnique({
    where: where(agentId, datasetId),
    include: { publications: { select: { channel: true }, orderBy: { channel: "asc" } } },
  });
  if (!row) throw notFound("Dataset");
  return {
    agentId,
    datasetId,
    template: row.template,
    revision: row.revision,
    enabled: row.enabled,
    integrations: row.publications.map((p) => p.channel),
  };
}

async function changeGrant(
  tx: Tx,
  input: Extract<DatasetChange, { kind: "grant" | "revoke" }>,
): Promise<Prisma.InputJsonObject> {
  const { agentId, datasetId, credentialId } = input;
  const credential = await tx.datasetCredential.findUnique({ where: { id: credentialId } });
  if (!credential) throw notFound("Credential");
  const { clientId, channel } = credential;
  const scope = { agentId, datasetId, credentialId };
  const selector = { credentialId_agentId_datasetId: scope };
  const before = await tx.datasetGrant.findUnique({
    where: selector,
    select: { company: true, branch: true },
  });
  const audit = { clientId, credentialId, channel, before };
  if (input.kind === "revoke") {
    await tx.datasetGrant.deleteMany({ where: scope });
    return { ...audit, after: null };
  }
  const link = await tx.clientAgentAccess.findUnique({
    where: { clientId_agentId: { agentId, clientId } },
    select: {
      client: { select: { status: true, authorityVersion: true, credentialsUpdatedAt: true } },
    },
  });
  if (
    link?.client.status !== "active" ||
    link.client.authorityVersion !== credential.authorityVersion ||
    link.client.credentialsUpdatedAt.getTime() !== credential.credentialsUpdatedAt.getTime() ||
    credential.expiresAt <= new Date()
  )
    throw forbidden();
  const { company, branch } = input;
  await tx.datasetGrant.upsert({
    where: selector,
    create: { ...scope, company, branch, clientId },
    update: { company, branch, generation: randomUUID() },
  });
  return { ...audit, after: { company, branch } };
}

export class PrismaDatasetRepository implements DatasetRepository {
  credential(actor: DirectoryActor, input: CredentialChange, key?: IssuedKey): Promise<string> {
    return withAuthority(actor, async (tx) => {
      const audit = {
        id: randomUUID(),
        actorUserId: actor.id,
        actorRole: "admin",
        eventType: "datasets." + input.kind,
        direction: "control",
        ...(actor.requestId ? { requestId: actor.requestId } : {}),
      };
      if (input.kind === "withdraw") {
        const record = await tx.datasetCredential.findUnique({ where: { id: input.credentialId } });
        if (!record) throw notFound("Credential");
        await tx.datasetCredential.delete({ where: { id: record.id } });
        await tx.auditEvent.create({
          data: {
            ...audit,
            payloadJson: {
              clientId: record.clientId,
              channel: record.channel,
              credentialId: record.id,
            },
          },
        });
        return record.id;
      }
      const client = await tx.client.findFirst({
        where: { id: input.clientId, status: "active", user: { status: "active" } },
        select: { authorityVersion: true, credentialsUpdatedAt: true },
      });
      if (!client || !key) throw forbidden();
      const { channel, clientId } = input;
      const { id } = await tx.datasetCredential.create({
        data: { ...client, clientId, channel, keyHash: key.hash, expiresAt: key.expiresAt },
      });
      await tx.auditEvent.create({
        data: {
          ...audit,
          payloadJson: {
            clientId,
            channel,
            credentialId: id,
            expiresAt: key.expiresAt.toISOString(),
          },
        },
      });
      return id;
    });
  }
  state(actor: DirectoryActor, agentId: string, datasetId: string): Promise<DatasetState> {
    return withAuthority(actor, (tx) => state(tx, agentId, datasetId), true);
  }
  change(actor: DirectoryActor, input: DatasetChange): Promise<DatasetState> {
    return withAuthority(actor, async (tx) => {
      const { agentId, revision, datasetId } = input;
      const identities = await tx.$queryRaw<
        { owner: string }[]
      >`SELECT user_id AS owner FROM agent_identities WHERE agent_id=${agentId} FOR UPDATE`;
      const ownerId = identities[0]?.owner;
      if (!ownerId) throw notFound("Agent");
      const existing = await tx.dataset.findUnique({ where: where(agentId, datasetId) });
      if ((existing?.revision ?? 0) !== revision) throw conflict("Stale dataset revision");
      const before = existing ? await state(tx, agentId, datasetId) : null;
      let grant: Prisma.InputJsonObject | undefined;
      if (input.kind === "register") {
        const { database, dialect, identityHash, template } = input;
        // Replacing a source always withdraws its old grants and publications.
        if (existing) await tx.dataset.delete({ where: where(agentId, datasetId) });
        await tx.dataset.create({
          data: {
            id: datasetId,
            agentId,
            ownerId,
            template,
            database,
            dialect,
            identityHash,
            revision: revision + 1,
          },
        });
      } else {
        if (!existing || existing.ownerId !== ownerId)
          throw conflict("Register the current installation first");
        await tx.dataset.update({
          where: where(agentId, datasetId),
          data: {
            revision: { increment: 1 },
            ...(input.kind === "enable" && {
              enabled: input.enabled,
              generation: { increment: 1 },
            }),
          },
        });
        if (input.kind === "publish") {
          const scope = { agentId, datasetId, channel: input.channel };
          await tx.datasetPublication.deleteMany({ where: scope });
          if (input.enabled) await tx.datasetPublication.create({ data: scope });
        } else if (input.kind !== "enable") grant = await changeGrant(tx, input);
      }
      const after = await state(tx, agentId, datasetId);
      await tx.auditEvent.create({
        data: {
          id: randomUUID(),
          agentId,
          actorUserId: actor.id,
          actorRole: "admin",
          eventType: "datasets." + input.kind,
          direction: "control",
          ...(actor.requestId ? { requestId: actor.requestId } : {}),
          payloadJson: {
            datasetId,
            before: before ? { ...before } : null,
            after: { ...after },
            ...(grant ? { grant } : {}),
          },
        },
      });
      return after;
    });
  }

  async resolve(hash: string, target?: DatasetTarget): Promise<ReadGrant[]> {
    // An oversized credential may still have <= 1000 visible grants. In that case
    // evaluate the original visibility cap first, in the same database snapshot.
    const filter = target
      ? Prisma.sql`WHERE (g.agent_id=${target.agentId} AND g.dataset_id=${target.datasetId})
          OR EXISTS (SELECT 1 FROM dataset_grants
                     WHERE credential_id=(SELECT id FROM authorized) OFFSET ${grantLimit})`
      : Prisma.empty;
    // One consistent view of the credential and all live permissions.
    const sql = Prisma.sql`
 WITH authorized AS MATERIALIZED (
 SELECT k.id,k.channel,k.client_id FROM dataset_credentials k
 JOIN clients c ON c.id=k.client_id AND c.status='active' AND c.authority_version=k.authority_version AND c.credentials_updated_at=k.credentials_updated_at
 JOIN users u ON u.id=c.user_id AND u.status='active'
 WHERE k.key_hash=${hash} AND k.expires_at > (clock_timestamp() AT TIME ZONE 'UTC')
 ), permitted AS MATERIALIZED (
 SELECT g.*,p.generation AS publication
 FROM authorized k JOIN dataset_grants g ON g.credential_id=k.id AND g.client_id=k.client_id
 JOIN client_agent_accesses l ON (g.client_id,g.agent_id)=(l.client_id,l.agent_id)
 JOIN dataset_publications p ON (p.agent_id,p.dataset_id,p.channel)=(g.agent_id,g.dataset_id,k.channel)
 ${filter}
 )
 SELECT k.client_id AS "clientId",k.channel,v.*
 FROM authorized k LEFT JOIN LATERAL (
 SELECT d.id AS "datasetId",d.template,d.owner_id AS "ownerId",d.agent_id AS "agentId",a.name AS "agentName",
 g.company,g.branch,d.database,d.identity_hash AS "identityHash",d.dialect,true AS published,
 concat(d.generation,':',g.publication,':',g.generation) AS generation
 FROM permitted g JOIN datasets d ON (g.agent_id,g.dataset_id)=(d.agent_id,d.id)
 JOIN agents a ON a.agent_id=d.agent_id AND a.status='active'
 JOIN agent_identities i ON i.agent_id=a.agent_id AND i.user_id=d.owner_id
 JOIN users owner ON owner.id=i.user_id AND owner.status='active'
 WHERE g.credential_id=k.id AND d.enabled
 ) v ON TRUE ORDER BY v."agentId",v."datasetId" LIMIT ${grantLimit + 1}`;
    const rows = await readGrants(sql, target !== undefined);
    if (!rows[0] || !channels.includes(rows[0].channel)) throw unauthorized();
    if (rows.length > grantLimit) throw forbidden();
    return rows.filter(
      (row): row is ReadGrant =>
        row.datasetId !== null &&
        row.datasetId !== "" &&
        (!target || (row.agentId === target.agentId && row.datasetId === target.datasetId)) &&
        templates.includes(row.template) &&
        ["sybase", "mssql", "postgres"].includes(row.dialect),
    );
  }
}
