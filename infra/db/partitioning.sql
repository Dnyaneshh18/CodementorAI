-- ============================================================================
-- Stage 3 (10L -> 30L+ users): PostgreSQL Partitioning & Retention Setup
-- Apply during initial provisioning or maintenance migration window.
-- ============================================================================

-- 1. Partitioned execution_history (monthly RANGE partitions by created_at)
CREATE TABLE IF NOT EXISTS execution_history_partitioned (
  id varchar NOT NULL DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL,
  code text NOT NULL,
  language text NOT NULL,
  stdin text,
  output text NOT NULL,
  error text,
  exit_code integer NOT NULL,
  execution_time bigint NOT NULL,
  memory_usage bigint,
  success boolean NOT NULL DEFAULT true,
  created_at timestamp NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE INDEX IF NOT EXISTS idx_exec_hist_part_user_date
  ON execution_history_partitioned (user_id, created_at DESC);

-- Example monthly partitions (automate creation via pg_partman in production)
CREATE TABLE IF NOT EXISTS execution_history_2026_12
  PARTITION OF execution_history_partitioned
  FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');

CREATE TABLE IF NOT EXISTS execution_history_2027_01
  PARTITION OF execution_history_partitioned
  FOR VALUES FROM ('2027-01-01') TO ('2027-02-01');

-- 2. Partitioned battle_submissions (monthly RANGE partitions by submitted_at)
CREATE TABLE IF NOT EXISTS battle_submissions_partitioned (
  id varchar NOT NULL DEFAULT gen_random_uuid(),
  battle_id varchar NOT NULL,
  user_id varchar NOT NULL,
  code text NOT NULL,
  language text NOT NULL,
  is_final boolean NOT NULL DEFAULT true,
  ai_score integer,
  ai_feedback text,
  test_results json,
  rank integer,
  submitted_at timestamp NOT NULL DEFAULT now(),
  PRIMARY KEY (id, submitted_at)
) PARTITION BY RANGE (submitted_at);

CREATE INDEX IF NOT EXISTS idx_battle_sub_part_battle_rank
  ON battle_submissions_partitioned (battle_id, rank);

-- 3. Retention example: archive partitions older than 90 days to S3/R2 then DROP TABLE:
-- DROP TABLE IF EXISTS execution_history_2026_08;
