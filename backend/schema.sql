CREATE TABLE IF NOT EXISTS lms_users (
  id CHAR(36) PRIMARY KEY,
  email VARCHAR(254) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  full_name VARCHAR(255),
  role ENUM('super_admin', 'admin', 'user') NOT NULL DEFAULT 'user',
  is_approved BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_sign_in_at TIMESTAMP(3) NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lms_sessions (
  token_hash BINARY(32) PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  expires_at TIMESTAMP(3) NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX sessions_user (user_id),
  INDEX sessions_expiry (expires_at),
  FOREIGN KEY (user_id) REFERENCES lms_users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lms_lead_downloads (
  id CHAR(36) PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  scope ENUM('filtered', 'selected') NOT NULL,
  lead_count INT UNSIGNED NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX downloads_user_time (user_id, created_at),
  INDEX downloads_time (created_at),
  FOREIGN KEY (user_id) REFERENCES lms_users(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lms_records (
  collection VARCHAR(64) NOT NULL,
  id CHAR(36) NOT NULL,
  data JSON NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  record_university_id VARCHAR(36) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(data, '$.university_id'))) VIRTUAL,
  record_batch_id VARCHAR(36) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(data, '$.batch_id'))) VIRTUAL,
  record_user_id VARCHAR(36) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(data, '$.user_id'))) VIRTUAL,
  record_status VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(data, '$.status'))) VIRTUAL,
  record_email VARCHAR(254) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(data, '$.email'))) VIRTUAL,
  record_mobile VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(data, '$.mobile'))) VIRTUAL,
  record_history_at DATETIME(3) GENERATED ALWAYS AS (CASE WHEN collection = 'upload_batches' THEN CAST(SUBSTRING_INDEX(REPLACE(REPLACE(COALESCE(NULLIF(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(data, '$.scheduled_at')), 'null'), ''), NULLIF(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(data, '$.completed_at')), 'null'), ''), NULLIF(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(data, '$.created_at')), 'null'), ''), created_at), 'T', ' '), 'Z', ''), '+', 1) AS DATETIME(3)) ELSE NULL END) VIRTUAL,
  record_inbound_id VARCHAR(255) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(data, '$.extra_data.inbound_lead_id'))) VIRTUAL,
  record_retry_eligible TINYINT GENERATED ALWAYS AS (collection = 'leads' AND record_status IN ('Fail','failed') AND CAST(JSON_UNQUOTE(JSON_EXTRACT(data, '$.retry_count')) AS DECIMAL(20,4)) < 10 AND JSON_UNQUOTE(JSON_EXTRACT(data, '$.deleted_at')) IS NULL) VIRTUAL,
  record_location_retry TINYINT GENERATED ALWAYS AS (collection = 'leads' AND record_status = 'Fail' AND JSON_EXTRACT(data, '$.deleted_at') IS NULL AND JSON_EXTRACT(data, '$.extra_data.inbound_lead_id') IS NOT NULL AND (LOWER(JSON_UNQUOTE(JSON_EXTRACT(data, '$.api_response'))) LIKE '%state%' OR LOWER(JSON_UNQUOTE(JSON_EXTRACT(data, '$.api_response'))) LIKE '%city%')) VIRTUAL,
  PRIMARY KEY (collection, id),
  INDEX records_inbound (collection, record_inbound_id),
  INDEX records_retry_scan (collection, record_retry_eligible, created_at),
  INDEX records_location_retry (collection, record_location_retry, record_university_id, created_at),
  INDEX records_history (collection, record_history_at),
  INDEX records_created (collection, created_at),
  INDEX records_university (collection, record_university_id, created_at),
  INDEX records_batch (collection, record_batch_id, created_at),
  INDEX records_user (collection, record_user_id, created_at),
  INDEX records_status (collection, record_status, created_at),
  INDEX records_email (collection, record_email),
  INDEX records_mobile (collection, record_mobile)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lms_transactions (
  id CHAR(36) PRIMARY KEY,
  batch_id CHAR(36) NOT NULL,
  university_id CHAR(36) NOT NULL,
  user_id CHAR(36) NOT NULL,
  request_key VARCHAR(255) NOT NULL,
  response_key VARCHAR(255),
  status VARCHAR(32) NOT NULL,
  http_status SMALLINT UNSIGNED,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX transactions_batch (batch_id, created_at),
  INDEX transactions_university (university_id, created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lms_crm_mobile (
  mobile VARCHAR(32) PRIMARY KEY,
  contact_id CHAR(36) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lms_lead_queue (
  batch_id CHAR(36) NOT NULL,
  lead_index INT UNSIGNED NOT NULL,
  task JSON NOT NULL,
  status ENUM('queued', 'processing', 'done', 'needs_review') NOT NULL DEFAULT 'queued',
  error VARCHAR(1000),
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (batch_id, lead_index),
  INDEX queue_next (status, created_at),
  INDEX queue_batch_status (batch_id, status, lead_index)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lms_lead_deletion_audit (
  id CHAR(36) PRIMARY KEY,
  request_id CHAR(36) NOT NULL,
  lead_id CHAR(36) NOT NULL,
  collection VARCHAR(64) NOT NULL,
  actor_id CHAR(36) NOT NULL,
  reason VARCHAR(500) NOT NULL,
  method VARCHAR(64) NOT NULL,
  request_ip VARCHAR(64) NOT NULL,
  snapshot JSON NOT NULL,
  deleted_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX deletion_audit_lead (lead_id, deleted_at),
  INDEX deletion_audit_actor (actor_id, deleted_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lms_inbound_ids (
  connection_id CHAR(36) NOT NULL,
  external_key_hash BINARY(32) NOT NULL,
  payload_hash BINARY(32) NOT NULL,
  lead_id CHAR(36) NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (connection_id, external_key_hash)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lms_source_reviews (
  id CHAR(36) PRIMARY KEY,
  source VARCHAR(200) NOT NULL,
  medium VARCHAR(200) NOT NULL DEFAULT '',
  proposed_source VARCHAR(200) NOT NULL DEFAULT '',
  proposed_medium VARCHAR(200) NOT NULL DEFAULT '',
  note TEXT NOT NULL,
  status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
  user_id CHAR(36) NOT NULL,
  reviewed_by CHAR(36) NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  reviewed_at TIMESTAMP(3) NULL,
  INDEX source_review_status (status, created_at),
  INDEX source_review_user (user_id, created_at)
) ENGINE=InnoDB;
