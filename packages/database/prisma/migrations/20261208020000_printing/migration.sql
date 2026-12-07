-- CreateEnum
CREATE TYPE "PrintStatus" AS ENUM ('QUEUED', 'CLAIMED', 'SUBMITTED', 'CONFIRMED', 'FAILED', 'UNKNOWN', 'CANCELLED');

-- AlterTable
ALTER TABLE "assets" ADD COLUMN     "labelCopies" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "label_templates" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "categoryId" UUID,
    "layout" JSONB NOT NULL,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 1,

    CONSTRAINT "label_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "label_revisions" (
    "templateId" UUID NOT NULL,
    "version" BIGINT NOT NULL,
    "layout" JSONB NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "label_revisions_pkey" PRIMARY KEY ("templateId","version")
);

-- CreateTable
CREATE TABLE "label_profiles" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "media" VARCHAR(20) NOT NULL,
    "twoColor" BOOLEAN NOT NULL DEFAULT false,
    "version" BIGINT NOT NULL DEFAULT 1,

    CONSTRAINT "label_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "print_agents" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "pairingHash" TEXT,
    "pairingExpiresAt" TIMESTAMPTZ(3),
    "tokenHash" TEXT,
    "revokedAt" TIMESTAMPTZ(3),
    "lastSeen" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "discovered" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "print_agents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "printers" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "agentId" UUID NOT NULL,
    "profileId" UUID NOT NULL,
    "queueName" VARCHAR(200) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "mediaConfirmedAt" TIMESTAMPTZ(3) NOT NULL,
    "disabledAt" TIMESTAMPTZ(3),
    "version" BIGINT NOT NULL DEFAULT 1,

    CONSTRAINT "printers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "print_jobs" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "printerId" UUID NOT NULL,
    "status" "PrintStatus" NOT NULL DEFAULT 'QUEUED',
    "requestedBy" UUID NOT NULL,
    "payload" BYTEA NOT NULL,
    "payloadHash" CHAR(64) NOT NULL,
    "snapshot" JSONB NOT NULL,
    "priorJobId" UUID,
    "queueName" VARCHAR(200) NOT NULL,
    "printerVersion" BIGINT NOT NULL,
    "leaseUntil" TIMESTAMPTZ(3),
    "claimHash" CHAR(64),
    "resultMessage" VARCHAR(200),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "print_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public_links" (
    "assetId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "encryptedToken" TEXT NOT NULL,
    "allowedFields" TEXT[],
    "revokedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "public_links_pkey" PRIMARY KEY ("assetId")
);

-- CreateIndex
CREATE INDEX "label_templates_workspaceId_categoryId_idx" ON "label_templates"("workspaceId", "categoryId");

-- CreateIndex
CREATE UNIQUE INDEX "label_templates_workspaceId_id_key" ON "label_templates"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "label_profiles_workspaceId_id_key" ON "label_profiles"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "label_profiles_workspaceId_name_key" ON "label_profiles"("workspaceId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "print_agents_pairingHash_key" ON "print_agents"("pairingHash");

-- CreateIndex
CREATE UNIQUE INDEX "print_agents_tokenHash_key" ON "print_agents"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "print_agents_workspaceId_id_key" ON "print_agents"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "printers_workspaceId_id_key" ON "printers"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "printers_agentId_queueName_key" ON "printers"("agentId", "queueName");

-- CreateIndex
CREATE INDEX "print_jobs_workspaceId_status_createdAt_idx" ON "print_jobs"("workspaceId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "print_jobs_printerId_status_idx" ON "print_jobs"("printerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "public_links_tokenHash_key" ON "public_links"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "public_links_workspaceId_assetId_key" ON "public_links"("workspaceId", "assetId");

-- AddForeignKey
ALTER TABLE "label_templates" ADD CONSTRAINT "label_templates_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "label_revisions" ADD CONSTRAINT "label_revisions_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "label_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "label_profiles" ADD CONSTRAINT "label_profiles_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "print_agents" ADD CONSTRAINT "print_agents_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "printers" ADD CONSTRAINT "printers_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "printers" ADD CONSTRAINT "printers_workspaceId_agentId_fkey" FOREIGN KEY ("workspaceId", "agentId") REFERENCES "print_agents"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "printers" ADD CONSTRAINT "printers_workspaceId_profileId_fkey" FOREIGN KEY ("workspaceId", "profileId") REFERENCES "label_profiles"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "print_jobs" ADD CONSTRAINT "print_jobs_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "print_jobs" ADD CONSTRAINT "print_jobs_workspaceId_printerId_fkey" FOREIGN KEY ("workspaceId", "printerId") REFERENCES "printers"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public_links" ADD CONSTRAINT "public_links_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public_links" ADD CONSTRAINT "public_links_workspaceId_assetId_fkey" FOREIGN KEY ("workspaceId", "assetId") REFERENCES "assets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX one_active_label_per_category ON label_templates ("workspaceId", "categoryId")
WHERE "categoryId" IS NOT NULL AND "archivedAt" IS NULL;

ALTER TABLE assets ADD CONSTRAINT asset_label_copies_valid CHECK ("labelCopies" = 1 OR (type = 'CABLE' AND "labelCopies" = 2));

