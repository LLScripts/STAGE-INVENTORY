-- AlterTable
ALTER TABLE "installations" ADD COLUMN     "syncEpoch" UUID NOT NULL DEFAULT gen_random_uuid();

-- CreateTable
CREATE TABLE "sync_changes" (
    "sequence" BIGSERIAL NOT NULL,
    "workspaceId" UUID NOT NULL,
    "entityId" UUID NOT NULL,
    "version" BIGINT NOT NULL,
    "deleted" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sync_changes_pkey" PRIMARY KEY ("sequence")
);

-- CreateIndex
CREATE INDEX "sync_changes_workspaceId_sequence_idx" ON "sync_changes"("workspaceId", "sequence");

-- AddForeignKey
ALTER TABLE "sync_changes" ADD CONSTRAINT "sync_changes_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION stage_asset_sync_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    workspace_id uuid;
BEGIN
    workspace_id := CASE WHEN TG_OP = 'DELETE' THEN OLD."workspaceId" ELSE NEW."workspaceId" END;
    -- Keep per-workspace sequence allocation in commit order.
    PERFORM 1 FROM workspaces WHERE id = workspace_id FOR UPDATE;
    IF TG_OP = 'DELETE' THEN
        INSERT INTO sync_changes ("workspaceId", "entityId", version, deleted)
        VALUES (workspace_id, OLD.id, OLD.version + 1, TRUE);
        RETURN OLD;
    END IF;
    INSERT INTO sync_changes ("workspaceId", "entityId", version, deleted)
    VALUES (workspace_id, NEW.id, NEW.version, NEW."deletedAt" IS NOT NULL);
    RETURN NEW;
END
$$;

CREATE TRIGGER asset_sync AFTER INSERT OR UPDATE OR DELETE ON assets
FOR EACH ROW EXECUTE FUNCTION stage_asset_sync_change();

INSERT INTO sync_changes ("workspaceId", "entityId", version, deleted)
SELECT "workspaceId", id, version, "deletedAt" IS NOT NULL FROM assets ORDER BY "workspaceId", id;

