-- ============================================================================
-- Stage 3: TimescaleDB Hypertable for learning_analytics (ANALYTICS_SINK=postgres)
-- ============================================================================
CREATE EXTENSION IF NOT EXISTS timescaledb;

SELECT create_hypertable(
  'learning_analytics',
  'date',
  chunk_time_interval => INTERVAL '7 days',
  if_not_exists => TRUE
);

ALTER TABLE learning_analytics SET (
  timescaledb.compress,
  timescaledb.compress_segmentby = 'user_id, language'
);

SELECT add_compression_policy('learning_analytics', INTERVAL '30 days', if_not_exists => TRUE);
SELECT add_retention_policy('learning_analytics', INTERVAL '365 days', if_not_exists => TRUE);
