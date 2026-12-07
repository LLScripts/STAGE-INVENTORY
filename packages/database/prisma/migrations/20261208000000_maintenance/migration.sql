-- CreateTable
CREATE TABLE "maintenance_tasks" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "title" VARCHAR(100) NOT NULL,
    "nextDue" DATE,
    "intervalDays" INTEGER,
    "lastCompletedAt" TIMESTAMPTZ(3),
    "note" VARCHAR(1000),
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 1,

    CONSTRAINT "maintenance_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "maintenance_records" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "taskId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "completedAt" TIMESTAMPTZ(3) NOT NULL,
    "successful" BOOLEAN NOT NULL,
    "note" VARCHAR(1000),
    "cost" DECIMAL(14,2),
    "currency" CHAR(3),

    CONSTRAINT "maintenance_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "repairs" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "description" VARCHAR(1000) NOT NULL,
    "resolution" VARCHAR(1000),
    "actorId" UUID NOT NULL,
    "cost" DECIMAL(14,2),
    "currency" CHAR(3),
    "resolvedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 1,

    CONSTRAINT "repairs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "entityId" UUID NOT NULL,
    "type" VARCHAR(32) NOT NULL,
    "dueKey" VARCHAR(32) NOT NULL,
    "message" VARCHAR(320) NOT NULL,
    "readAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "maintenance_tasks_workspaceId_nextDue_idx" ON "maintenance_tasks"("workspaceId", "nextDue");

-- CreateIndex
CREATE INDEX "maintenance_tasks_workspaceId_assetId_idx" ON "maintenance_tasks"("workspaceId", "assetId");

-- CreateIndex
CREATE UNIQUE INDEX "maintenance_tasks_workspaceId_id_key" ON "maintenance_tasks"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "maintenance_records_workspaceId_taskId_completedAt_idx" ON "maintenance_records"("workspaceId", "taskId", "completedAt");

-- CreateIndex
CREATE INDEX "repairs_workspaceId_assetId_resolvedAt_idx" ON "repairs"("workspaceId", "assetId", "resolvedAt");

-- CreateIndex
CREATE INDEX "notifications_userId_readAt_createdAt_idx" ON "notifications"("userId", "readAt", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_workspaceId_userId_entityId_type_dueKey_key" ON "notifications"("workspaceId", "userId", "entityId", "type", "dueKey");

-- AddForeignKey
ALTER TABLE "maintenance_tasks" ADD CONSTRAINT "maintenance_tasks_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_tasks" ADD CONSTRAINT "maintenance_tasks_workspaceId_assetId_fkey" FOREIGN KEY ("workspaceId", "assetId") REFERENCES "assets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_records_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_records_workspaceId_taskId_fkey" FOREIGN KEY ("workspaceId", "taskId") REFERENCES "maintenance_tasks"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repairs" ADD CONSTRAINT "repairs_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repairs" ADD CONSTRAINT "repairs_workspaceId_assetId_fkey" FOREIGN KEY ("workspaceId", "assetId") REFERENCES "assets"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

