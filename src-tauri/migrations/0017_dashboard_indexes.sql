-- Both access directions are used: document -> people and person -> documents.
CREATE INDEX IF NOT EXISTS idx_document_entities_entity_document
    ON document_entities(entity_id, document_id);
-- Overview, publication cards and story members join from a monitoring item.
CREATE INDEX IF NOT EXISTS idx_event_items_monitor_relation
    ON event_items(monitor_item_id, relation, event_id);
