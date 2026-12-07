CREATE FUNCTION append_asset_barcode_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    workspace uuid;
    asset_key uuid;
BEGIN
    workspace := CASE WHEN TG_OP = 'DELETE' THEN OLD."workspaceId" ELSE NEW."workspaceId" END;
    asset_key := CASE WHEN TG_OP = 'DELETE' THEN OLD."assetId" ELSE NEW."assetId" END;
    PERFORM 1 FROM workspaces WHERE id = workspace FOR UPDATE;
    INSERT INTO sync_changes ("workspaceId", "entityId", version, deleted)
    SELECT workspace, id, version, "deletedAt" IS NOT NULL FROM assets WHERE id = asset_key AND "workspaceId" = workspace;
    RETURN NULL;
END;
$$;

CREATE TRIGGER barcode_sync AFTER INSERT OR UPDATE OR DELETE ON asset_barcodes
FOR EACH ROW EXECUTE FUNCTION append_asset_barcode_change();

UPDATE installations SET "syncEpoch" = gen_random_uuid();
