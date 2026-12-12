CREATE TABLE IF NOT EXISTS world_lead_translations (
    document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    original_title TEXT NOT NULL,
    original TEXT NOT NULL,
    translated TEXT NOT NULL,
    source_sha256 TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
);
