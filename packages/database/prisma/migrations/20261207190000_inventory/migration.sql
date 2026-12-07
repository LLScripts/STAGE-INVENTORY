-- CreateEnum
CREATE TYPE "AssetType" AS ENUM ('DEVICE', 'CABLE', 'RACK', 'CASE', 'QUANTITY', 'CONSUMABLE', 'SET', 'OTHER');

-- CreateEnum
CREATE TYPE "AssetCondition" AS ENUM ('NEW', 'VERY_GOOD', 'GOOD', 'USED', 'DAMAGED', 'BROKEN', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "AssetStatus" AS ENUM ('AVAILABLE', 'IN_USE', 'RESERVED', 'LOANED', 'IN_REPAIR', 'MISSING');

-- CreateEnum
CREATE TYPE "CustomFieldType" AS ENUM ('TEXT', 'NUMBER', 'DATE', 'BOOLEAN', 'CHOICE', 'URL');

-- CreateEnum
CREATE TYPE "AssetFileKind" AS ENUM ('PHOTO', 'INVOICE', 'MANUAL');

-- CreateTable
CREATE TABLE "categories" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "parentId" UUID,
    "name" VARCHAR(100) NOT NULL,
    "prefix" VARCHAR(8) NOT NULL,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 1,

    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "number_counters" (
    "prefix" VARCHAR(8) NOT NULL,
    "nextNumber" BIGINT NOT NULL,

    CONSTRAINT "number_counters_pkey" PRIMARY KEY ("prefix")
);

-- CreateTable
CREATE TABLE "assets" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "inventoryNumber" VARCHAR(35) NOT NULL,
    "type" "AssetType" NOT NULL,
    "categoryId" UUID,
    "name" VARCHAR(100) NOT NULL,
    "manufacturer" VARCHAR(150),
    "model" VARCHAR(150),
    "serialNumber" VARCHAR(150),
    "description" TEXT,
    "condition" "AssetCondition" NOT NULL DEFAULT 'UNKNOWN',
    "status" "AssetStatus" NOT NULL DEFAULT 'AVAILABLE',
    "ownerId" UUID,
    "responsibleId" UUID,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "purchaseDate" DATE,
    "purchasePrice" DECIMAL(14,2),
    "currency" CHAR(3),
    "productUrl" TEXT,
    "weight" DECIMAL(12,3),
    "powerW" DECIMAL(12,3),
    "notes" TEXT,
    "details" JSONB NOT NULL DEFAULT '{}',
    "customValues" JSONB NOT NULL DEFAULT '{}',
    "quantity" DECIMAL(18,3) NOT NULL DEFAULT 1,
    "unit" VARCHAR(32),
    "archivedAt" TIMESTAMPTZ(3),
    "deletedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 1,

    CONSTRAINT "assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "custom_fields" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "categoryId" UUID,
    "name" VARCHAR(100) NOT NULL,
    "type" "CustomFieldType" NOT NULL,
    "options" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 1,

    CONSTRAINT "custom_fields_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asset_templates" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 1,

    CONSTRAINT "asset_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asset_files" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "storageKey" UUID NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "mime" VARCHAR(100) NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "kind" "AssetFileKind" NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asset_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mutation_receipts" (
    "workspaceId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "key" UUID NOT NULL,
    "fingerprint" CHAR(64) NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mutation_receipts_pkey" PRIMARY KEY ("workspaceId","actorId","key")
);

-- CreateIndex
CREATE INDEX "categories_workspaceId_parentId_idx" ON "categories"("workspaceId", "parentId");

-- CreateIndex
CREATE UNIQUE INDEX "categories_workspaceId_id_key" ON "categories"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "assets_inventoryNumber_key" ON "assets"("inventoryNumber");

-- CreateIndex
CREATE INDEX "assets_workspaceId_status_id_idx" ON "assets"("workspaceId", "status", "id");

-- CreateIndex
CREATE INDEX "assets_workspaceId_categoryId_id_idx" ON "assets"("workspaceId", "categoryId", "id");

-- CreateIndex
CREATE INDEX "assets_workspaceId_type_id_idx" ON "assets"("workspaceId", "type", "id");

-- CreateIndex
CREATE UNIQUE INDEX "assets_workspaceId_id_key" ON "assets"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "custom_fields_workspaceId_categoryId_idx" ON "custom_fields"("workspaceId", "categoryId");

-- CreateIndex
CREATE UNIQUE INDEX "asset_templates_workspaceId_name_key" ON "asset_templates"("workspaceId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "asset_files_storageKey_key" ON "asset_files"("storageKey");

-- CreateIndex
CREATE INDEX "asset_files_workspaceId_assetId_idx" ON "asset_files"("workspaceId", "assetId");

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_workspaceId_parentId_fkey" FOREIGN KEY ("workspaceId", "parentId") REFERENCES "categories"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_workspaceId_categoryId_fkey" FOREIGN KEY ("workspaceId", "categoryId") REFERENCES "categories"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_workspaceId_categoryId_fkey" FOREIGN KEY ("workspaceId", "categoryId") REFERENCES "categories"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_templates" ADD CONSTRAINT "asset_templates_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_files" ADD CONSTRAINT "asset_files_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asset_files" ADD CONSTRAINT "asset_files_workspaceId_assetId_fkey" FOREIGN KEY ("workspaceId", "assetId") REFERENCES "assets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mutation_receipts" ADD CONSTRAINT "mutation_receipts_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX categories_active_sibling_name_key
ON categories ("workspaceId", "parentId", lower(name)) NULLS NOT DISTINCT
WHERE "archivedAt" IS NULL;

ALTER TABLE number_counters ADD CONSTRAINT number_counters_positive CHECK ("nextNumber" >= 2);
ALTER TABLE assets ADD CONSTRAINT assets_quantity_valid CHECK (
    (type IN ('QUANTITY', 'CONSUMABLE') AND quantity >= 0)
    OR (type NOT IN ('QUANTITY', 'CONSUMABLE') AND quantity = 1)
);
ALTER TABLE assets ADD CONSTRAINT assets_money_valid CHECK (
    ("purchasePrice" IS NULL AND currency IS NULL) OR ("purchasePrice" IS NOT NULL AND "purchasePrice" >= 0 AND currency IS NOT NULL)
);

CREATE FUNCTION prevent_inventory_number_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."inventoryNumber" IS DISTINCT FROM OLD."inventoryNumber" THEN
        RAISE EXCEPTION 'inventory number is immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER assets_inventory_number_immutable BEFORE UPDATE OF "inventoryNumber" ON assets
FOR EACH ROW EXECUTE FUNCTION prevent_inventory_number_change();

INSERT INTO categories (id, "workspaceId", name, prefix, "updatedAt")
SELECT gen_random_uuid(), w.id, seed.name, seed.prefix, CURRENT_TIMESTAMP
FROM workspaces AS w
CROSS JOIN (VALUES
    ('Audio', 'AUD'), ('Licht', 'LGT'), ('Kabel', 'CBL'), ('Geräte', 'DEV'), ('Racks', 'RCK'),
    ('Cases', 'CAS'), ('Netzwerk', 'NET'), ('IT', 'IT'), ('Werkzeug', 'TLS'), ('Zubehör', 'ACC'),
    ('Verbrauch', 'CON'), ('Standortausstattung', 'LOC'), ('Sets', 'SET')
) AS seed(name, prefix)
WHERE w."archivedAt" IS NULL;

