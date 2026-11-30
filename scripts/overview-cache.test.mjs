import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

function cache() {
  const calls = [];
  const storage = { getItem(key) { return this[key] ?? null; }, setItem(key, value) { this[key] = value; }, removeItem(key) { delete this[key]; } };
  const desktopApi = { dashboardFor(monitor, period) { return new Promise((resolve, reject) => calls.push({ monitor, period, resolve, reject })); } };
  const source = stripTypeScriptTypes(readFileSync(new URL('../src/overviewCache.ts', import.meta.url), 'utf8'))
    .replace(/^import .*desktopApi.*;$/m, '').replace(/^export /gm, '');
  const context = vm.createContext({ desktopApi, localStorage: storage });
  vm.runInContext(source + '\nglobalThis.api = { loadOverview, invalidateOverview, peekOverview };', context);
  return { ...context.api, calls };
}
const sample = label => ({ trend: [], recent: [], label });

test('concurrent forced refreshes share one request for a monitor and period', async () => {
  const c = cache();
  const a = c.loadOverview('lukashenko', 30, true);
  const b = c.loadOverview('lukashenko', 30, true);
  assert.equal(a, b); assert.equal(c.calls.length, 1);
  c.calls[0].resolve(sample('current')); await a;
  assert.equal(c.peekOverview('lukashenko', 30).data.label, 'current');
});

test('an import invalidation starts a new request and ignores a late old snapshot', async () => {
  const c = cache(); const a = c.loadOverview('lukashenko', 30);
  c.invalidateOverview('lukashenko');
  const b = c.loadOverview('lukashenko', 30, true);
  assert.notEqual(a, b); assert.equal(c.calls.length, 2);
  c.calls[0].resolve(sample('old')); await a;
  assert.equal(c.peekOverview('lukashenko', 30), null);
  assert.equal(c.loadOverview('lukashenko', 30, true), b);
  c.calls[1].resolve(sample('new')); await b;
  assert.equal(c.peekOverview('lukashenko', 30).data.label, 'new');
});

test('different periods and monitors remain independent', async () => {
  const c = cache(); const pending = [c.loadOverview('lukashenko', 30), c.loadOverview('lukashenko', 7), c.loadOverview('world_trends', 30)];
  assert.equal(c.calls.length, 3);
  c.calls.forEach((call, index) => call.resolve(sample(String(index)))); await Promise.all(pending);
  assert.equal(c.peekOverview('lukashenko', 30).data.label, '0');
  assert.equal(c.peekOverview('world_trends', 30).data.label, '2');
});

test('failed reads release their slot and can be retried', async () => {
  const c = cache(); const a = c.loadOverview('lukashenko', 30);
  c.calls[0].reject(new Error('temporary read failure')); await assert.rejects(a);
  const b = c.loadOverview('lukashenko', 30, true); assert.equal(c.calls.length, 2);
  c.calls[1].resolve(sample('recovered')); await b;
});
