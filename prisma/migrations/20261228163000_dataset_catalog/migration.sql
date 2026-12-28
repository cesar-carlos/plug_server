-- CreateTable
CREATE TABLE "datasets" (
    "agent_id" VARCHAR(36) NOT NULL,
    "id" VARCHAR(48) NOT NULL,
    "owner_id" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "database" TEXT NOT NULL,
    "identity_hash" CHAR(64) NOT NULL,
    "dialect" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "generation" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "datasets_pkey" PRIMARY KEY ("agent_id","id")
);

-- CreateTable
CREATE TABLE "dataset_publications" (
    "agent_id" VARCHAR(36) NOT NULL,
    "dataset_id" VARCHAR(48) NOT NULL,
    "channel" TEXT NOT NULL,
    "generation" UUID NOT NULL,

    CONSTRAINT "dataset_publications_pkey" PRIMARY KEY ("agent_id","dataset_id","channel")
);

-- CreateTable
CREATE TABLE "dataset_grants" (
    "client_id" TEXT NOT NULL,
    "agent_id" VARCHAR(36) NOT NULL,
    "dataset_id" VARCHAR(48) NOT NULL,
    "credential_id" UUID NOT NULL,
    "generation" UUID NOT NULL,
    "company" INTEGER NOT NULL,
    "branch" INTEGER NOT NULL,

    CONSTRAINT "dataset_grants_pkey" PRIMARY KEY ("credential_id","agent_id","dataset_id")
);

-- CreateTable
CREATE TABLE "dataset_credentials" (
    "id" UUID NOT NULL,
    "client_id" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "authority_version" INTEGER NOT NULL,
    "credentials_updated_at" TIMESTAMP(3) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "key_hash" CHAR(64) NOT NULL,

    CONSTRAINT "dataset_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "dataset_grants_client_id_agent_id_idx" ON "dataset_grants"("client_id", "agent_id");

-- CreateIndex
CREATE INDEX "dataset_grants_agent_id_dataset_id_idx" ON "dataset_grants"("agent_id", "dataset_id");

-- CreateIndex
CREATE UNIQUE INDEX "dataset_credentials_key_hash_key" ON "dataset_credentials"("key_hash");

-- CreateIndex
CREATE INDEX "dataset_credentials_client_id_idx" ON "dataset_credentials"("client_id");

-- CreateIndex
CREATE UNIQUE INDEX "dataset_credentials_id_client_id_key" ON "dataset_credentials"("id", "client_id");

-- AddForeignKey
ALTER TABLE "datasets" ADD CONSTRAINT "datasets_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("agent_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dataset_publications" ADD CONSTRAINT "dataset_publications_agent_id_dataset_id_fkey" FOREIGN KEY ("agent_id", "dataset_id") REFERENCES "datasets"("agent_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dataset_grants" ADD CONSTRAINT "dataset_grants_credential_id_client_id_fkey" FOREIGN KEY ("credential_id", "client_id") REFERENCES "dataset_credentials"("id", "client_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dataset_grants" ADD CONSTRAINT "dataset_grants_client_id_agent_id_fkey" FOREIGN KEY ("client_id", "agent_id") REFERENCES "client_agent_accesses"("client_id", "agent_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dataset_grants" ADD CONSTRAINT "dataset_grants_agent_id_dataset_id_fkey" FOREIGN KEY ("agent_id", "dataset_id") REFERENCES "datasets"("agent_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dataset_credentials" ADD CONSTRAINT "dataset_credentials_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;
