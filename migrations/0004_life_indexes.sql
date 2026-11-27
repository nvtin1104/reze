-- 0004_life_indexes: covering index for fast monthly/daily/category expense aggregations
CREATE INDEX IF NOT EXISTS idx_exp_active_date_cat ON expenses(deleted_ms, date, category, amount);
