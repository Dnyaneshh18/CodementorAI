-- Safe, strictly additive migration for Phase 0 feature tables.
-- Never drops or modifies any existing table or column.

DO $$ BEGIN
  CREATE TYPE activity_type AS ENUM ('bug_hunt', 'ghost_battle', 'io_challenge', 'problem_solved');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS bug_hunts (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  language text NOT NULL,
  buggy_code text NOT NULL,
  expected_output text NOT NULL,
  solution_hint text NOT NULL,
  active_date date NOT NULL UNIQUE,
  difficulty varchar(20) NOT NULL DEFAULT 'easy',
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bug_hunt_attempts (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bug_hunt_id varchar NOT NULL REFERENCES bug_hunts(id) ON DELETE CASCADE,
  submitted_code text NOT NULL,
  passed boolean NOT NULL DEFAULT false,
  time_taken_sec integer NOT NULL,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bug_hunt_attempts_user_hunt
  ON bug_hunt_attempts (user_id, bug_hunt_id, created_at);

CREATE TABLE IF NOT EXISTS ghost_replays (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  problem_id varchar NOT NULL REFERENCES problem_bank(id) ON DELETE CASCADE,
  language text NOT NULL,
  events_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  duration_sec integer NOT NULL,
  passed boolean NOT NULL DEFAULT false,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ghost_replays_problem_passed
  ON ghost_replays (problem_id, passed);

CREATE TABLE IF NOT EXISTS io_challenges (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL UNIQUE,
  prompt text NOT NULL,
  language text NOT NULL,
  starter_code text NOT NULL,
  sample_interactions_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  time_limit_sec integer NOT NULL DEFAULT 300
);

CREATE TABLE IF NOT EXISTS mistake_vault (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  language text NOT NULL,
  broken_line text NOT NULL,
  root_cause text NOT NULL,
  fix_line text NOT NULL,
  topic_tag text NOT NULL DEFAULT 'general',
  review_count integer NOT NULL DEFAULT 0,
  mastered boolean NOT NULL DEFAULT false,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mistake_vault_user_mastered
  ON mistake_vault (user_id, mastered, created_at);

CREATE TABLE IF NOT EXISTS user_streaks (
  user_id varchar PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  current_streak integer NOT NULL DEFAULT 0,
  longest_streak integer NOT NULL DEFAULT 0,
  freeze_count integer NOT NULL DEFAULT 0,
  last_active_date date,
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS activity_log (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  activity_type activity_type NOT NULL,
  date date NOT NULL,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_activity_log_user_date
  ON activity_log (user_id, date);

CREATE TABLE IF NOT EXISTS mini_rooms (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(6) NOT NULL UNIQUE,
  host_user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  problem_id varchar NOT NULL REFERENCES problem_bank(id) ON DELETE CASCADE,
  duration_min integer NOT NULL DEFAULT 30,
  starts_at timestamp NOT NULL DEFAULT now(),
  ends_at timestamp NOT NULL,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mini_room_participants (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id varchar NOT NULL REFERENCES mini_rooms(id) ON DELETE CASCADE,
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  passed boolean NOT NULL DEFAULT false,
  best_time_sec integer,
  submitted_at timestamp
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_mini_room_participant
  ON mini_room_participants (room_id, user_id);
