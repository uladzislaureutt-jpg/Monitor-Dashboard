import test from 'node:test';
import assert from 'node:assert/strict';
import {worldDelta} from './world-delta.ts';
const hash='a'.repeat(64), bodyHash='b'.repeat(64);
const article={document_id:'wt-doc:a',provenance:{delivery_sha256:hash}};
const body={document_id:'wt-doc:a',text:'Original article',text_sha256:bodyHash};
test('new clients receive a complete recovery payload',()=>{
  const d=worldDelta([article],[body],{},{});assert.equal(d.publications.length,1);assert.equal(d.fullTexts.length,1);
});
test('acknowledged articles and original bodies are not resent',()=>{
  const d=worldDelta([article],[body],{final_publications:1},{documents:{'wt-doc:a':hash},full_texts:{'wt-doc:a':bodyHash}});
  assert.equal(d.publications.length,0);assert.equal(d.fullTexts.length,0);assert.deepEqual(d.metrics.cached_publications,{'wt-doc:a':hash});assert.equal(d.metrics.final_publications,1);
});
test('changed metadata, newly available bodies and aliases are delivered',()=>{
  const d=worldDelta([{...article,provenance:{...article.provenance,superseded_document_ids:['old']}}],[body],{},{documents:{'wt-doc:a':hash}});
  assert.equal(d.publications.length,1);assert.equal(d.fullTexts.length,1);
  assert.equal(worldDelta([article],[body],{},{documents:{'wt-doc:a':'c'.repeat(64)}}).publications.length,1);
});
test('invalid cache claims do not remove anything',()=>{
  assert.equal(worldDelta([article],[body],{},{documents:{'wt-doc:a':'bad'},full_texts:{'wt-doc:a':'bad'}}).publications.length,1);
});
