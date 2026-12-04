-- Track announcement reads separately from the notification inbox.
-- Apply manually after reviewing the target TiDB database.
CREATE TABLE IF NOT EXISTS site_update_reads (
  user_id CHAR(36) NOT NULL,
  site_update_id CHAR(36) NOT NULL,
  read_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id, site_update_id),
  CONSTRAINT fk_site_update_reads_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_site_update_reads_update FOREIGN KEY (site_update_id) REFERENCES site_updates(id) ON DELETE CASCADE,
  KEY idx_site_update_reads_update (site_update_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
