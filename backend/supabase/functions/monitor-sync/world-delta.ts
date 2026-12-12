type Row = Record<string, any>;
export type WorldCache = { documents?: Record<string,string>; full_texts?: Record<string,string> };

function hashes(value: unknown): Record<string,string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).slice(0,10000).filter(([id,hash]) =>
    id.startsWith('wt-doc:') && id.length<=200 && typeof hash==='string' && /^[a-f0-9]{64}$/.test(hash)));
}

/** Pure payload transformation; the full checkpoint remains unchanged at source. */
export function worldDelta(publications: Row[], fullTexts: Row[], metrics: Row, cache: WorldCache): {publications:Row[];fullTexts:Row[];metrics:Row} {
  const documents=hashes(cache.documents), texts=hashes(cache.full_texts);
  const omitted:Record<string,string>={};
  const kept=publications.filter(row => {
    const hash=row.provenance?.delivery_sha256;
    // Alias reconciliation is a database mutation, so always deliver those rows.
    if(row.provenance?.superseded_document_ids?.length) return true;
    if(typeof hash==='string' && documents[row.document_id]===hash) {
      omitted[row.document_id]=hash;return false;
    }
    return true;
  });
  const bodies=fullTexts.filter(row => typeof row.text_sha256!=='string' || texts[row.document_id]!==row.text_sha256);
  return {publications:kept,fullTexts:bodies,metrics:{...metrics,cached_publications:omitted,
    delta_delivery:{publications_sent:kept.length,publications_cached:Object.keys(omitted).length,
      full_texts_sent:bodies.length,full_texts_cached:fullTexts.length-bodies.length}}};
}
