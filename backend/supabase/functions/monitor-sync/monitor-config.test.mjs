import {test} from 'node:test';
import assert from 'node:assert/strict';
import {monitors} from './monitor-config.ts';
test('World Trends uses the dedicated private repository and server-only read token',()=>{
 assert.deepEqual(monitors.world_trends,{repo:'vogan446-commits/World-Trends-Monitor',prefix:'dashboard-bundle-world-trends-',secret:'GITHUB_WORLD_TRENDS_TOKEN',firstCompleteArchiveAt:'2026-11-29T09:16:00Z'});
 assert.equal(monitors.social_economic.repo,'uladzislaureutt-jpg/SE-monitor');
 assert.equal(monitors.lukashenko.repo,'vladreuth-cmd/M-Trouble');
 assert.equal(monitors.tiktok.repo,'vlreuth-ctrl/TikTok-Monitor');
 assert.equal(new Set(Object.values(monitors).map(v=>v.prefix)).size,4);
});
