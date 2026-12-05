-- ============================================================================
-- Stage 3: ClickHouse Analytics Table (ANALYTICS_SINK=clickhouse)
-- ============================================================================
CREATE TABLE IF NOT EXISTS execution_analytics (
  user_id String,
  language LowCardinality(String),
  bucket_date Date,
  executions_count UInt32,
  success_rate Float32,
  average_time_ms Float32,
  ingested_at DateTime DEFAULT now()
)
ENGINE = SummingMergeTree((executions_count))
PARTITION BY toYYYYMM(bucket_date)
ORDER BY (user_id, language, bucket_date)
TTL bucket_date + INTERVAL 365 DAY;
