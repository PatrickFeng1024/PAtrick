CREATE INDEX idx_local_runs_queued_rule ON local_runs(rule_name, priority DESC, run_id)
WHERE state = 'queued';
