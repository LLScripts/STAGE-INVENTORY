CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

CREATE INDEX assets_name_trgm ON assets USING GIN (name public.gin_trgm_ops) WHERE "deletedAt" IS NULL;
CREATE INDEX assets_inventory_number_trgm ON assets USING GIN ("inventoryNumber" public.gin_trgm_ops) WHERE "deletedAt" IS NULL;
CREATE INDEX assets_manufacturer_trgm ON assets USING GIN (manufacturer public.gin_trgm_ops) WHERE "deletedAt" IS NULL;
CREATE INDEX assets_model_trgm ON assets USING GIN (model public.gin_trgm_ops) WHERE "deletedAt" IS NULL;
CREATE INDEX assets_serial_number_trgm ON assets USING GIN ("serialNumber" public.gin_trgm_ops) WHERE "deletedAt" IS NULL;
CREATE INDEX assets_tags_search ON assets USING GIN (tags) WHERE "deletedAt" IS NULL;
CREATE INDEX locations_code_trgm ON locations USING GIN (code public.gin_trgm_ops) WHERE "archivedAt" IS NULL;
CREATE INDEX locations_name_trgm ON locations USING GIN (name public.gin_trgm_ops) WHERE "archivedAt" IS NULL;
CREATE INDEX bookings_name_trgm ON bookings USING GIN (name public.gin_trgm_ops);
