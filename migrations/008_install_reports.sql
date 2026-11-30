-- Install completion reports and compressed evidence images, matching the verified legacy workflow.
CREATE TABLE IF NOT EXISTS install_reports (
  id CHAR(36) NOT NULL PRIMARY KEY,
  job_id CHAR(36) NOT NULL UNIQUE,
  job_number VARCHAR(100) NOT NULL,
  checker_name VARCHAR(160) NOT NULL,
  checker_user_id CHAR(36) NOT NULL,
  specifications_checked BOOLEAN NOT NULL,
  neatness_checked BOOLEAN NOT NULL,
  warranty_seal_applied BOOLEAN NOT NULL,
  computer_type VARCHAR(120) NOT NULL,
  brand VARCHAR(120) NOT NULL,
  photos_json JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_install_reports_job FOREIGN KEY (job_id) REFERENCES install_jobs(id),
  CONSTRAINT fk_install_reports_checker FOREIGN KEY (checker_user_id) REFERENCES users(id),
  KEY idx_install_reports_created (created_at),
  KEY idx_install_reports_job_number (job_number)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
