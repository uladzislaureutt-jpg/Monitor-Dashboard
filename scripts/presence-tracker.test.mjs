import test from 'node:test';
import assert from 'node:assert/strict';
import {createPresenceTracker,isPresenceInteraction} from '../src/presenceTracker.ts';
test('opening once, actual activity independently, five minute throttle', async () => {
 let time=1000; const calls=[]; const t=createPresenceTracker(async event=>{calls.push(event)},()=>time);
 await t.open(); await t.open(); await t.activity(); await t.activity();
 assert.deepEqual(calls,['open','activity']);
 time+=299999; await t.activity(); assert.equal(calls.length,2);
 time+=1; await t.activity(); assert.deepEqual(calls,['open','activity','activity']);
 t.dispose(); time+=300000; await t.activity(); assert.equal(calls.length,3);
});
test('retry failure without polling and no concurrent duplicate',async()=>{
 let time=1000; let calls=0; const t=createPresenceTracker(async()=>{calls++; if(calls===1)throw Error('offline')},()=>time);
 await t.open(); await t.open(); assert.equal(calls,1); time+=30000;
 await Promise.all([t.open(),t.open()]); assert.equal(calls,2);
});
test('only trusted foreground input is activity',()=>{
 assert.equal(isPresenceInteraction(true,'visible',true),true);
 assert.equal(isPresenceInteraction(false,'visible',true),false);
 assert.equal(isPresenceInteraction(true,'hidden',true),false);
 assert.equal(isPresenceInteraction(true,'visible',false),false);
});
