-- Column additions are guarded in initialize_database for interrupted upgrades.
UPDATE world_publication_ledger
SET first_observed_at=(SELECT d.first_seen_at FROM documents d WHERE d.document_uid=world_publication_ledger.document_uid);
