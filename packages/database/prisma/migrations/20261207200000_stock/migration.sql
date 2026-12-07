-- CreateEnum
CREATE TYPE "CableTestResult" AS ENUM ('PASSED', 'FAILED', 'INCONCLUSIVE');

-- AlterTable
ALTER TABLE "assets" ADD COLUMN     "lastCableTest" TIMESTAMPTZ(3),
ADD COLUMN     "locationId" UUID;

-- CreateTable
CREATE TABLE "locations" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "code" VARCHAR(35) NOT NULL,
    "parentId" UUID,
    "notes" VARCHAR(1000),
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 1,

    CONSTRAINT "locations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asset_movements" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "fromId" UUID,
    "toId" UUID,
    "note" VARCHAR(1000),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asset_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_transactions" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "actorId" UUID,
    "operationId" UUID,
    "delta" DECIMAL(18,3) NOT NULL,
    "balance" DECIMAL(18,3) NOT NULL,
    "reason" VARCHAR(200) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "set_members" (
    "workspaceId" UUID NOT NULL,
    "setId" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,

    CONSTRAINT "set_members_pkey" PRIMARY KEY ("workspaceId","setId","assetId")
);

-- CreateTable
CREATE TABLE "cable_tests" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "result" "CableTestResult" NOT NULL,
    "note" VARCHAR(1000),
    "testedAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cable_tests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "locations_code_key" ON "locations"("code");

-- CreateIndex
CREATE INDEX "locations_workspaceId_parentId_idx" ON "locations"("workspaceId", "parentId");

-- CreateIndex
CREATE UNIQUE INDEX "locations_workspaceId_id_key" ON "locations"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "asset_movements_workspaceId_assetId_createdAt_idx" ON "asset_movements"("workspaceId", "assetId", "createdAt");

-- CreateIndex
CREATE INDEX "stock_transactions_workspaceId_assetId_createdAt_idx" ON "stock_transactions"("workspaceId", "assetId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transactions_workspaceId_actorId_operationId_key" ON "stock_transactions"("workspaceId", "actorId", "operationId");

-- CreateIndex
CREATE INDEX "set_members_workspaceId_assetId_idx" ON "set_members"("workspaceId", "assetId");

-- CreateIndex
CREATE INDEX "cable_tests_workspaceId_assetId_testedAt_idx" ON "cable_tests"("workspaceId", "assetId", "testedAt");

-- CreateIndex
CREATE INDEX "assets_workspaceId_locationId_id_idx" ON "assets"("workspaceId", "locationId", "id");

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_workspaceId_locationId_fkey" FOREIGN KEY ("workspaceId", "locationId") REFERENCES "locations"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "locations" ADD CONSTRAINT "locations_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "locations" ADD CONSTRAINT "locations_workspaceId_parentId_fkey" FOREIGN KEY ("workspaceId", "parentId") REFERENCES "locations"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_movements" ADD CONSTRAINT "asset_movements_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_movements" ADD CONSTRAINT "asset_movements_workspaceId_assetId_fkey" FOREIGN KEY ("workspaceId", "assetId") REFERENCES "assets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_movements" ADD CONSTRAINT "asset_movements_workspaceId_fromId_fkey" FOREIGN KEY ("workspaceId", "fromId") REFERENCES "locations"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_movements" ADD CONSTRAINT "asset_movements_workspaceId_toId_fkey" FOREIGN KEY ("workspaceId", "toId") REFERENCES "locations"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transactions" ADD CONSTRAINT "stock_transactions_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transactions" ADD CONSTRAINT "stock_transactions_workspaceId_assetId_fkey" FOREIGN KEY ("workspaceId", "assetId") REFERENCES "assets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "set_members" ADD CONSTRAINT "set_members_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "set_members" ADD CONSTRAINT "set_members_workspaceId_setId_fkey" FOREIGN KEY ("workspaceId", "setId") REFERENCES "assets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "set_members" ADD CONSTRAINT "set_members_workspaceId_assetId_fkey" FOREIGN KEY ("workspaceId", "assetId") REFERENCES "assets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cable_tests" ADD CONSTRAINT "cable_tests_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cable_tests" ADD CONSTRAINT "cable_tests_workspaceId_assetId_fkey" FOREIGN KEY ("workspaceId", "assetId") REFERENCES "assets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX locations_active_sibling_name_key
ON locations ("workspaceId", "parentId", lower(name)) NULLS NOT DISTINCT
WHERE "archivedAt" IS NULL;

ALTER TABLE stock_transactions ADD CONSTRAINT stock_balance_valid CHECK (balance >= 0 AND delta <> 0);
ALTER TABLE set_members ADD CONSTRAINT set_member_valid CHECK (quantity > 0 AND "setId" <> "assetId");

INSERT INTO stock_transactions (id, "workspaceId", "assetId", delta, balance, reason)
SELECT gen_random_uuid(), "workspaceId", id, quantity, quantity, 'Übernommener Anfangsbestand'
FROM assets WHERE type IN ('QUANTITY', 'CONSUMABLE') AND quantity > 0;

