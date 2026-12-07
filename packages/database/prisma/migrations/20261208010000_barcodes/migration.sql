-- CreateEnum
CREATE TYPE "BarcodeKind" AS ENUM ('PRODUCT', 'CUSTOM');

-- CreateTable
CREATE TABLE "asset_barcodes" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "value" VARCHAR(200) NOT NULL,
    "symbology" VARCHAR(16) NOT NULL,
    "kind" "BarcodeKind" NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asset_barcodes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "asset_barcodes_workspaceId_value_idx" ON "asset_barcodes"("workspaceId", "value");

-- CreateIndex
CREATE UNIQUE INDEX "asset_barcodes_workspaceId_assetId_value_key" ON "asset_barcodes"("workspaceId", "assetId", "value");

-- AddForeignKey
ALTER TABLE "asset_barcodes" ADD CONSTRAINT "asset_barcodes_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_barcodes" ADD CONSTRAINT "asset_barcodes_workspaceId_assetId_fkey" FOREIGN KEY ("workspaceId", "assetId") REFERENCES "assets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX asset_barcodes_custom_workspace_value_key
ON asset_barcodes ("workspaceId", value) WHERE kind = 'CUSTOM';

