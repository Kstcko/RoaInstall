-- Widen avatar storage to match the supported 2 MiB (2,097,152 bytes) image upload limit.
-- This is an additive capacity increase; apply manually after reviewing the target TiDB database.
ALTER TABLE users MODIFY COLUMN avatar MEDIUMTEXT NULL;
