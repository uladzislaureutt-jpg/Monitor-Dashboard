ALTER TABLE world_publication_ledger ADD COLUMN first_observed_at TEXT;
UPDATE world_publication_ledger
SET first_observed_at=(SELECT d.first_seen_at FROM documents d WHERE d.document_uid=world_publication_ledger.document_uid);
ALTER TABLE world_headline_translations ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
