-- DropIndex
DROP INDEX "bookings_name_trgm";

-- AlterTable
ALTER TABLE "workspaces" ADD COLUMN     "brandLogo" TEXT,
ADD COLUMN     "brandName" VARCHAR(100);

-- CreateTable
CREATE TABLE "favorites" (
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "favorites_pkey" PRIMARY KEY ("workspaceId","userId","assetId")
);

-- CreateTable
CREATE TABLE "recent_assets" (
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "seenAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "recent_assets_pkey" PRIMARY KEY ("workspaceId","userId","assetId")
);

-- CreateIndex
CREATE INDEX "favorites_workspaceId_userId_createdAt_idx" ON "favorites"("workspaceId", "userId", "createdAt");

-- CreateIndex
CREATE INDEX "recent_assets_workspaceId_userId_seenAt_idx" ON "recent_assets"("workspaceId", "userId", "seenAt");

-- AddForeignKey
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_workspaceId_assetId_fkey" FOREIGN KEY ("workspaceId", "assetId") REFERENCES "assets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recent_assets" ADD CONSTRAINT "recent_assets_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recent_assets" ADD CONSTRAINT "recent_assets_workspaceId_assetId_fkey" FOREIGN KEY ("workspaceId", "assetId") REFERENCES "assets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

