-- Atlas is free software: no licence keys, seats or portal check-in.
-- `install_id` stays, the first-boot setup token is derived from it.
ALTER TABLE org_settings DROP COLUMN IF EXISTS license, DROP COLUMN IF EXISTS license_status;
