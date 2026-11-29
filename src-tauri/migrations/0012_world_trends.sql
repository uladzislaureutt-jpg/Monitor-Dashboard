CREATE TABLE IF NOT EXISTS world_trend_snapshots (
    run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    trend_id TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    source_count INTEGER NOT NULL CHECK(source_count >= 3),
    score REAL NOT NULL DEFAULT 0,
    document_ids_json TEXT NOT NULL,
    PRIMARY KEY(run_id, trend_id)
);
CREATE INDEX IF NOT EXISTS idx_world_trend_snapshots_trend ON world_trend_snapshots(trend_id, run_id);
