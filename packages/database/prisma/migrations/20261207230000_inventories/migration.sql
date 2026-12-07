-- AlterTable
ALTER TABLE "assets" ADD COLUMN     "lastInventoryAt" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "inventories" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "scope" JSONB NOT NULL,
    "actorId" UUID NOT NULL,
    "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMPTZ(3),
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 1,

    CONSTRAINT "inventories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_items" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "inventoryId" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "inventoryNumber" VARCHAR(35) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "isQuantity" BOOLEAN NOT NULL,
    "expectedQty" DECIMAL(18,3) NOT NULL,
    "actualQty" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "expectedLocationId" UUID,
    "expectedLocationName" VARCHAR(100),
    "actualLocationId" UUID,
    "wrongLocation" BOOLEAN NOT NULL DEFAULT false,
    "condition" "AssetCondition",
    "lastScannedAt" TIMESTAMPTZ(3),
    "version" BIGINT NOT NULL DEFAULT 1,

    CONSTRAINT "inventory_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_scans" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "inventoryId" UUID NOT NULL,
    "code" VARCHAR(200) NOT NULL,
    "actorId" UUID NOT NULL,
    "operationId" UUID NOT NULL,
    "outcome" VARCHAR(16) NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_scans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "inventories_workspaceId_startedAt_idx" ON "inventories"("workspaceId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "inventories_workspaceId_id_key" ON "inventories"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "inventory_items_workspaceId_inventoryId_id_idx" ON "inventory_items"("workspaceId", "inventoryId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_items_inventoryId_assetId_key" ON "inventory_items"("inventoryId", "assetId");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_items_inventoryId_inventoryNumber_key" ON "inventory_items"("inventoryId", "inventoryNumber");

-- CreateIndex
CREATE INDEX "inventory_scans_inventoryId_outcome_createdAt_idx" ON "inventory_scans"("inventoryId", "outcome", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_scans_workspaceId_actorId_operationId_key" ON "inventory_scans"("workspaceId", "actorId", "operationId");

-- AddForeignKey
ALTER TABLE "inventories" ADD CONSTRAINT "inventories_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_workspaceId_inventoryId_fkey" FOREIGN KEY ("workspaceId", "inventoryId") REFERENCES "inventories"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_scans" ADD CONSTRAINT "inventory_scans_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_scans" ADD CONSTRAINT "inventory_scans_workspaceId_inventoryId_fkey" FOREIGN KEY ("workspaceId", "inventoryId") REFERENCES "inventories"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE inventory_items ADD CONSTRAINT inventory_qty_valid CHECK (
    "expectedQty" >= 0 AND "actualQty" >= 0 AND ("isQuantity" OR ("expectedQty" = 1 AND "actualQty" <= 1))
);
ALTER TABLE inventory_scans ADD CONSTRAINT inventory_scan_positive CHECK (quantity > 0);

