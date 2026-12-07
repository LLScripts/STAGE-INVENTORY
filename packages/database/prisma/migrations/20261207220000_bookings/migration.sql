-- CreateEnum
CREATE TYPE "BookingType" AS ENUM ('LOAN', 'EVENT');

-- CreateEnum
CREATE TYPE "BookingStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'CANCELLED');

-- CreateTable
CREATE TABLE "bookings" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "type" "BookingType" NOT NULL,
    "status" "BookingStatus" NOT NULL DEFAULT 'ACTIVE',
    "name" VARCHAR(150) NOT NULL,
    "borrowerId" UUID,
    "externalContact" VARCHAR(200),
    "venue" VARCHAR(200),
    "notes" VARCHAR(1000),
    "startAt" TIMESTAMPTZ(3) NOT NULL,
    "endAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 1,

    CONSTRAINT "bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_items" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "bookingId" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "packed" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "returned" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "conditionBefore" "AssetCondition",

    CONSTRAINT "booking_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loan_returns" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "conditionAfter" "AssetCondition",
    "note" VARCHAR(1000),
    "returnedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "loan_returns_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "bookings_workspaceId_type_status_startAt_idx" ON "bookings"("workspaceId", "type", "status", "startAt");

-- CreateIndex
CREATE INDEX "bookings_workspaceId_status_endAt_idx" ON "bookings"("workspaceId", "status", "endAt");

-- CreateIndex
CREATE UNIQUE INDEX "bookings_workspaceId_id_key" ON "bookings"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "booking_items_workspaceId_assetId_idx" ON "booking_items"("workspaceId", "assetId");

-- CreateIndex
CREATE UNIQUE INDEX "booking_items_workspaceId_id_key" ON "booking_items"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "booking_items_bookingId_assetId_key" ON "booking_items"("bookingId", "assetId");

-- CreateIndex
CREATE INDEX "loan_returns_workspaceId_itemId_returnedAt_idx" ON "loan_returns"("workspaceId", "itemId", "returnedAt");

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_items" ADD CONSTRAINT "booking_items_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_items" ADD CONSTRAINT "booking_items_workspaceId_bookingId_fkey" FOREIGN KEY ("workspaceId", "bookingId") REFERENCES "bookings"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_items" ADD CONSTRAINT "booking_items_workspaceId_assetId_fkey" FOREIGN KEY ("workspaceId", "assetId") REFERENCES "assets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_returns" ADD CONSTRAINT "loan_returns_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_returns" ADD CONSTRAINT "loan_returns_workspaceId_itemId_fkey" FOREIGN KEY ("workspaceId", "itemId") REFERENCES "booking_items"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE bookings ADD CONSTRAINT booking_period_valid CHECK ("startAt" < "endAt");
ALTER TABLE bookings ADD CONSTRAINT booking_recipient_valid CHECK (
    (type = 'EVENT' AND "borrowerId" IS NULL AND "externalContact" IS NULL)
    OR (type = 'LOAN' AND venue IS NULL AND (("borrowerId" IS NULL) <> ("externalContact" IS NULL)))
);
ALTER TABLE booking_items ADD CONSTRAINT booking_item_valid CHECK (
    quantity > 0 AND packed >= 0 AND packed <= quantity AND returned >= 0 AND returned <= quantity
);
ALTER TABLE loan_returns ADD CONSTRAINT return_quantity_valid CHECK (quantity > 0);

