-- Safe, strictly additive migration adding multi-language variants to bug_hunts.
ALTER TABLE bug_hunts
  ADD COLUMN IF NOT EXISTS variants_json jsonb NOT NULL DEFAULT '{}'::jsonb;
