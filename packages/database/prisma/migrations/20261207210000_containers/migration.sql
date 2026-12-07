-- CreateEnum
CREATE TYPE "RackFace" AS ENUM ('FRONT', 'REAR', 'BOTH');

-- CreateTable
CREATE TABLE "rack_profiles" (
    "assetId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "units" INTEGER NOT NULL,

    CONSTRAINT "rack_profiles_pkey" PRIMARY KEY ("assetId")
);

-- CreateTable
CREATE TABLE "asset_placements" (
    "assetId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "parentId" UUID NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL DEFAULT 1,
    "face" "RackFace",
    "startU" INTEGER,
    "heightU" INTEGER,

    CONSTRAINT "asset_placements_pkey" PRIMARY KEY ("assetId")
);

-- CreateIndex
CREATE UNIQUE INDEX "rack_profiles_workspaceId_assetId_key" ON "rack_profiles"("workspaceId", "assetId");

-- CreateIndex
CREATE INDEX "asset_placements_workspaceId_parentId_idx" ON "asset_placements"("workspaceId", "parentId");

-- CreateIndex
CREATE UNIQUE INDEX "asset_placements_workspaceId_assetId_key" ON "asset_placements"("workspaceId", "assetId");

-- AddForeignKey
ALTER TABLE "rack_profiles" ADD CONSTRAINT "rack_profiles_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rack_profiles" ADD CONSTRAINT "rack_profiles_workspaceId_assetId_fkey" FOREIGN KEY ("workspaceId", "assetId") REFERENCES "assets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_placements" ADD CONSTRAINT "asset_placements_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_placements" ADD CONSTRAINT "asset_placements_workspaceId_assetId_fkey" FOREIGN KEY ("workspaceId", "assetId") REFERENCES "assets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_placements" ADD CONSTRAINT "asset_placements_workspaceId_parentId_fkey" FOREIGN KEY ("workspaceId", "parentId") REFERENCES "assets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE rack_profiles ADD CONSTRAINT rack_units_valid CHECK (units BETWEEN 1 AND 100);
ALTER TABLE asset_placements ADD CONSTRAINT placement_valid CHECK (
    "assetId" <> "parentId" AND quantity > 0 AND
    ((face IS NULL AND "startU" IS NULL AND "heightU" IS NULL)
     OR (face IS NOT NULL AND "startU" IS NOT NULL AND "heightU" IS NOT NULL
         AND "startU" BETWEEN 1 AND 100 AND "heightU" BETWEEN 1 AND 100 AND quantity = 1))
);

