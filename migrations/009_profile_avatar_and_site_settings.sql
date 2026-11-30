-- Additive profile avatar columns and the site settings table.
-- Apply manually after reviewing the target TiDB database.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS avatar TEXT NULL,
  ADD COLUMN IF NOT EXISTS avatar_style VARCHAR(20) NULL DEFAULT 'circle';

CREATE TABLE IF NOT EXISTS site_settings (
  `key` VARCHAR(100) NOT NULL PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;