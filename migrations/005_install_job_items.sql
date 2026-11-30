-- Additive install-item storage. Apply only after validating the target TiDB schema and backup.
CREATE TABLE IF NOT EXISTS install_job_items (
  id CHAR(36) NOT NULL PRIMARY KEY,
  job_id CHAR(36) NOT NULL,
  item_name VARCHAR(255) NOT NULL,
  serial_number VARCHAR(160) NULL,
  department VARCHAR(160) NULL,
  assigned_user_id CHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_install_items_job FOREIGN KEY (job_id) REFERENCES install_jobs(id) ON DELETE CASCADE,
  CONSTRAINT fk_install_items_assignee FOREIGN KEY (assigned_user_id) REFERENCES users(id),
  UNIQUE KEY uq_install_item_serial (job_id,serial_number),
  KEY idx_install_items_job (job_id),
  KEY idx_install_items_assignee (assigned_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
