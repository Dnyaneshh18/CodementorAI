-- Upgrade an existing CodeMentorAI database before deploying the updated API.
-- New installations get these columns from npm run db:push.
BEGIN;
ALTER TABLE user_progress
  ADD COLUMN IF NOT EXISTS last_successful_day date,
  ADD COLUMN IF NOT EXISTS daily_successes integer NOT NULL DEFAULT 0;

-- The old API incremented problems_solved for every attempt. Correct only that
-- recognizable pattern, without relying on history rows that may have been deleted.
UPDATE user_progress
SET problems_solved = successful_executions
WHERE problems_solved = total_executions
  AND problems_solved > successful_executions;
COMMIT;
