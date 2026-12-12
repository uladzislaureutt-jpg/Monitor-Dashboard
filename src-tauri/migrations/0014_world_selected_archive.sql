CREATE TABLE IF NOT EXISTS world_published_documents (
    document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    first_selected_at TEXT NOT NULL,
    last_selected_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS world_trend_history (
    trend_id TEXT NOT NULL,
    snapshot_at TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    source_count INTEGER NOT NULL CHECK(source_count >= 3),
    score REAL NOT NULL,
    document_ids_json TEXT NOT NULL,
    PRIMARY KEY(trend_id, snapshot_at)
);
-- Statistical identities outlive cards; no headline, URL or body is retained.
CREATE TABLE IF NOT EXISTS world_publication_ledger (
    document_uid TEXT PRIMARY KEY,
    source_id INTEGER NOT NULL REFERENCES sources(id),
    published_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_world_ledger_source_date ON world_publication_ledger(source_id,published_at);
CREATE TABLE IF NOT EXISTS world_document_pins (
    document_uid TEXT PRIMARY KEY
);
