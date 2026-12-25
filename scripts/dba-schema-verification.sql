-- DBA read-only verification queries for the SO and Customer Name schema.
-- Select the intended database in the SQL client before running this file.
-- Every statement below is a SELECT. Nothing in this file changes schema or data.

-- 1. Table metadata: engine and default collation for the relevant tables.
SELECT
  TABLE_SCHEMA,
  TABLE_NAME,
  ENGINE,
  TABLE_COLLATION,
  CREATE_OPTIONS
FROM INFORMATION_SCHEMA.TABLES
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME IN ('install_jobs', 'job_sequences')
ORDER BY TABLE_NAME;

-- 2. Column metadata: verify types, lengths, nullability, charset, and collation.
SELECT
  TABLE_NAME,
  COLUMN_NAME,
  COLUMN_TYPE,
  CHARACTER_MAXIMUM_LENGTH,
  CHARACTER_OCTET_LENGTH,
  IS_NULLABLE,
  COLUMN_DEFAULT,
  CHARACTER_SET_NAME,
  COLLATION_NAME,
  COLUMN_KEY,
  EXTRA
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND (
    (TABLE_NAME = 'install_jobs'
      AND COLUMN_NAME IN ('id', 'customer_name', 'job_number'))
    OR
    (TABLE_NAME = 'job_sequences'
      AND COLUMN_NAME IN ('id', 'sequence_year', 'prefix', 'last_number'))
  )
ORDER BY TABLE_NAME, ORDINAL_POSITION;

-- 3. Index metadata: PRIMARY and UNIQUE indexes, including all indexed columns.
SELECT
  TABLE_NAME,
  INDEX_NAME,
  NON_UNIQUE,
  SEQ_IN_INDEX,
  COLUMN_NAME,
  SUB_PART
FROM INFORMATION_SCHEMA.STATISTICS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME IN ('install_jobs', 'job_sequences')
ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX;

-- 4. Engine transaction metadata, where the database exposes INFORMATION_SCHEMA.ENGINES.
SELECT
  t.TABLE_NAME,
  t.ENGINE,
  e.SUPPORT,
  e.TRANSACTIONS,
  e.XA,
  e.SAVEPOINTS
FROM INFORMATION_SCHEMA.TABLES AS t
LEFT JOIN INFORMATION_SCHEMA.ENGINES AS e
  ON e.ENGINE = t.ENGINE
WHERE t.TABLE_SCHEMA = DATABASE()
  AND t.TABLE_NAME IN ('install_jobs', 'job_sequences')
ORDER BY t.TABLE_NAME;

-- 5. Duplicate SO values according to the current job_number collation.
SELECT
  job_number,
  COUNT(*) AS duplicate_count
FROM install_jobs
WHERE job_number IS NOT NULL
GROUP BY job_number
HAVING COUNT(*) > 1
ORDER BY duplicate_count DESC, job_number;

-- 6. Case-folded SO candidates for DBA review if SO values should be case-insensitive.
SELECT
  LOWER(TRIM(job_number)) AS normalized_candidate,
  COUNT(*) AS candidate_count
FROM install_jobs
WHERE job_number IS NOT NULL
  AND TRIM(job_number) <> ''
GROUP BY LOWER(TRIM(job_number))
HAVING COUNT(*) > 1
ORDER BY candidate_count DESC, normalized_candidate;

-- 7. Duplicate sequence identifiers.
SELECT
  id,
  COUNT(*) AS duplicate_count
FROM job_sequences
GROUP BY id
HAVING COUNT(*) > 1
ORDER BY duplicate_count DESC, id;

-- 8. Duplicate sequence scopes used by the application.
SELECT
  sequence_year,
  prefix,
  COUNT(*) AS duplicate_count
FROM job_sequences
GROUP BY sequence_year, prefix
HAVING COUNT(*) > 1
ORDER BY duplicate_count DESC, sequence_year, prefix;

-- Before running query 9, confirm query 2 shows install_jobs.id and install_jobs.job_number.
-- 9. NULL, empty, or overlength SO values against the application limit of 100 characters.
SELECT
  id,
  job_number,
  CHAR_LENGTH(job_number) AS job_number_length
FROM install_jobs
WHERE job_number IS NULL
   OR TRIM(job_number) = ''
   OR CHAR_LENGTH(job_number) > 100
ORDER BY id;

-- 10. Run only if query 2 confirms that install_jobs.customer_name exists.
-- Checks legacy NULLs, empty values, and values beyond the application limit of 255 characters.
SELECT
  COUNT(*) AS total_rows,
  SUM(customer_name IS NULL) AS null_rows,
  SUM(customer_name IS NOT NULL AND TRIM(customer_name) = '') AS empty_rows,
  SUM(CHAR_LENGTH(customer_name) > 255) AS overlength_rows,
  MAX(CHAR_LENGTH(customer_name)) AS maximum_length
FROM install_jobs;

-- 11. Sequence values needing review; legacy rows may use older year/prefix conventions.
SELECT
  id,
  sequence_year,
  prefix,
  last_number,
  CHAR_LENGTH(id) AS id_length,
  CHAR_LENGTH(prefix) AS prefix_length
FROM job_sequences
WHERE id IS NULL
   OR TRIM(id) = ''
   OR sequence_year IS NULL
   OR prefix IS NULL
   OR TRIM(prefix) = ''
   OR last_number IS NULL
   OR last_number < 0
   OR last_number > 4294967295
   OR CHAR_LENGTH(id) > 36
   OR CHAR_LENGTH(prefix) > 16
ORDER BY sequence_year, prefix, id;

-- 12. Foreign keys to or from the relevant tables, including referential actions.
SELECT
  k.TABLE_NAME,
  k.CONSTRAINT_NAME,
  k.COLUMN_NAME,
  k.REFERENCED_TABLE_SCHEMA,
  k.REFERENCED_TABLE_NAME,
  k.REFERENCED_COLUMN_NAME,
  r.UPDATE_RULE,
  r.DELETE_RULE
FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE AS k
LEFT JOIN INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS AS r
  ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA
  AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
  AND r.TABLE_NAME = k.TABLE_NAME
WHERE k.CONSTRAINT_SCHEMA = DATABASE()
  AND k.REFERENCED_TABLE_NAME IS NOT NULL
  AND (
    k.TABLE_NAME IN ('install_jobs', 'job_sequences')
    OR k.REFERENCED_TABLE_NAME IN ('install_jobs', 'job_sequences')
  )
ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION;
