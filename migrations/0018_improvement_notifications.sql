ALTER TABLE improvements ADD COLUMN approved_at INTEGER;
ALTER TABLE improvements ADD COLUMN pr_check_at INTEGER;
CREATE INDEX improvements_due_pr ON improvements(group_id, pr_check_at) WHERE pr_check_at IS NOT NULL;
