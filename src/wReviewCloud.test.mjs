import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {mergeCloudPayload,fingerprint,CLOUD_LIMIT_BYTES,isNonemptyWorkspace,syncCloudWithTransport} from "./wReviewCloudCore.ts";
const item=(id,text="text")=>({id,title:"Статья "+id,source:"CNN",region:"США",
  url:"https://example.org/"+id,sourceText:text,editorialText:text,
  evidence:"P01:E01",evidenceData:{records:[],version:2},evidenceContract:6});
const empty=()=>({items:[],topic:"",tasks:[""],exclusions:"",targetChars:3000,
  samples:[],styleProfile:"",styleContract:0,editorialMap:null,selectedTrendIds:[],
  density:{quotes:"moderate",headlines:"moderate",experts:"moderate"},reviewText:"",
  reviewVariants:{},sectionTitles:[],boldPhrases:[],factCheck:null});
const slots=(contents,styles=[])=>{
 const states=[empty(),empty(),empty()];
 contents.forEach(([slot,items,topic])=>{states[slot]={...states[slot],items,topic};});
 return {names:["Тема 1","Тема 2","Тема 3"],
   slots:states.map(s=>({...s,samples:styles}))};
};
test("payload fingerprint is stable under PostgreSQL jsonb object-key reordering",()=>{
 const one={z:3,a:{f:1,c:[{y:2,x:1}]}};
 const two={a:{c:[{x:1,y:2}],f:1},z:3};
 assert.equal(fingerprint(one),fingerprint(two));
});
test("two offline computers contribute different articles to the SAME topic without losing Evidence",()=>{
 const a=slots([[0,[item("home")],"Мировая экономика"]]);
 const b=slots([[0,[item("office")],"Мировая экономика"]]);
 const r=mergeCloudPayload(a,b);
 assert.ok(r.value,r.reason);
 const ids=r.value.slots[0].items.map(x=>x.id);
 assert.deepEqual(ids.sort(),["home","office"]);
 assert.ok(r.value.slots[0].items.every(x=>x.evidenceContract===6));
});
test("second PC with empty pool downloads the populated canonical state",()=>{
 const home=slots([]);
 const office=slots([[0,[item("work")],"Лукашенко"]]);
 const r=mergeCloudPayload(home,office);
 assert.deepEqual(r.value,office);
});
test("different complete topics on home/office Tema 1 move into vacant slot without discarding either pool",()=>{
 const home=slots([[0,[item("home")],"Тема А"]]);
 const office=slots([[0,[item("office")],"Тема Б"]]);
 home.slots[0].editorialMap={version:3,trends:[{id:"T1"}]};
 const r=mergeCloudPayload(home,office);
 assert.ok(r.value,r.reason);
 assert.equal(r.value.slots[0].topic,"Тема Б");
 assert.equal(r.value.slots[1].topic,"Тема А");
 assert.equal(r.value.slots[0].items[0].id,"office");
 assert.equal(r.value.slots[1].items[0].id,"home");
 assert.equal(r.value.slots[1].editorialMap.version,3);
});
test("different topics cannot overwrite when all slots occupied",()=>{
 const home=slots([[0,[item("h0")],"А"],[1,[item("h1")],"Б"],[2,[item("h2")],"В"]]);
 const office=slots([[0,[item("o0")],"Г"],[1,[item("o1")],"Д"],[2,[item("o2")],"Е"]]);
 const r=mergeCloudPayload(home,office);
 assert.equal(r.value,null);
 assert.match(r.reason,/разные темы/);
});
test("different edits to the same Evidence article block rather than overwriting",()=>{
 const home=slots([[0,[item("x","Локальные правки")],"Одна тема"]]);
 const office=slots([[0,[item("x","Иные правки")],"Одна тема"]]);
 const r=mergeCloudPayload(home,office);
 assert.equal(r.value,null);
 assert.match(r.reason,/по-разному/);
});
test("five local and five remote samples never cause silent truncation",()=>{
 const home=slots([],Array.from({length:5},(_,i)=>({id:"h"+i,name:"Образец "+i,text:"авторский текст "+i})));
 const office=slots([],Array.from({length:5},(_,i)=>({id:"o"+i,name:"Образец "+i,text:"другой текст "+i})));
 const r=mergeCloudPayload(home,office);
 assert.equal(r.value,null);
 assert.match(r.reason,/более пяти/);
});
test("identical author sample IDs consolidate across workspace slots",()=>{
 const shared=[{id:"style-1",name:"ШОС_Бишкек",text:"Текст авторского образца"}];
 const home=slots([[1,[item("x")],"Сюжет"]],shared);
 const office=slots([[2,[item("y")],"Другой сюжет"]],shared);
 const r=mergeCloudPayload(home,office);
 assert.ok(r.value,r.reason);
 assert.equal(r.value.slots[0].samples.length,1);
 assert.equal(r.value.slots[1].samples.length,1);
 assert.equal(r.value.slots[2].samples.length,1);
 assert.equal(r.value.slots[1].items[0].id,"x");
 assert.equal(r.value.slots[2].items[0].id,"y");
});
test("never destroy a computed trend map while joining two independent pools",()=>{
 const home=slots([[0,[item("x")],"Тема"]]);
 const office=slots([[0,[item("y")],"Тема"]]);
 home.slots[0].editorialMap={version:3,trends:[{id:"T1"}]};
 const r=mergeCloudPayload(home,office);
 assert.equal(r.value,null);
 assert.match(r.reason,/сохранить обе рассчитанные карты/);
});
test("sync is per authenticated account with offline checkpoint and strict RLS",()=>{
 const ui=readFileSync(new URL("./views/WReviewView.tsx",import.meta.url),"utf8");
 const app=readFileSync(new URL("./App.tsx",import.meta.url),"utf8");
 const sql=readFileSync(new URL("../backend/supabase/migrations/20261022_w_review_cloud_state.sql",import.meta.url),"utf8");
 assert.ok(ui.includes("accountKey(userId),checkpointStore"));
 assert.ok(ui.includes("syncCloudOnce(userId,payload,baselineRef.current,memo)"));
 assert.ok(ui.includes("localStorage.setItem(accountKey(userId)"));
 assert.ok(app.includes("key={access.session!.userId} userId={access.session!.userId}"));
 assert.ok(sql.includes("enable row level security"));
 assert.ok(sql.includes("user_id=(select auth.uid())"));
 assert.ok(sql.includes("grant select,insert,update"));
 assert.ok(sql.includes("revoke all on public.w_review_cloud_state from anon"));
 assert.ok(CLOUD_LIMIT_BYTES<=4_800_000);
 assert.equal(isNonemptyWorkspace(empty()),false);
});

function mockCloud(initial){
 let row=initial, calls=[], failCAS=false;
 let transport={
  async inspect(){calls.push("inspect");return row?{revision:row.revision,updated_at:row.updated_at}:null;},
  async read(){calls.push("read");return row?structuredClone(row):null;},
  async write(revision,payload,expectedUpdatedAt){
   calls.push("write");
   if(failCAS||revision===0&&row||revision>0&&(!row||row.revision!==revision||row.updated_at!==expectedUpdatedAt))return null;
   row={revision:revision+1,payload:structuredClone(payload),updated_at:"time-"+(revision+1)};
   return {revision:row.revision,updated_at:row.updated_at};
  }
 };
 return {transport,calls,setCASFailure(){failCAS=true;},setRow(next){row=next;},row(){return row;}};
}
const syncBase=(row)=>({revision:row.revision,updatedAt:row.updated_at,fingerprint:fingerprint(row.payload)});
const sampleRow=(payload,revision=1,updated_at="time-"+revision)=>({revision,payload,updated_at});
test("unchanged polls are metadata only, including repeated polls and reopen with a saved baseline",async()=>{
 const row=sampleRow(slots([[0,[item("big","x".repeat(100_000))],"Обзор"]]));
 const mock=mockCloud(row);const base=syncBase(row);
 for(let i=0;i<5;i++){
  const outcome=await syncCloudWithTransport(row.payload,base,mock.transport);
  assert.equal(outcome.kind,"unchanged");
  assert.deepEqual(outcome.baseline,base);
 }
 assert.deepEqual(mock.calls,Array(5).fill("inspect"));
});
test("local edits at the same remote revision upload by CAS without download",async()=>{
 const row=sampleRow(slots([[0,[item("old")],"Обзор"]]));
 const mock=mockCloud(row);
 const local=slots([[0,[item("old"),item("new")],"Обзор"]]);
 const result=await syncCloudWithTransport(local,syncBase(row),mock.transport);
 assert.equal(result.kind,"uploaded");
 assert.deepEqual(mock.calls,["inspect","write"]);
 assert.deepEqual(mock.row().payload,local);
 assert.equal(result.baseline.revision,2);
 assert.equal(result.baseline.updatedAt,"time-2");
});
test("changed remote downloads once and new baseline stops repeated full downloads",async()=>{
 const first=sampleRow(slots([])),next=sampleRow(slots([[0,[item("new")],"Тема"]]),2);
 const mock=mockCloud(next);
 const result=await syncCloudWithTransport(first.payload,syncBase(first),mock.transport);
 assert.equal(result.kind,"downloaded");
 assert.deepEqual(mock.calls,["inspect","read"]);
 assert.deepEqual(result.payload,next.payload);
 const second=await syncCloudWithTransport(result.payload,result.baseline,mock.transport);
 assert.equal(second.kind,"unchanged");
 assert.deepEqual(mock.calls,["inspect","read","inspect"]);
});
test("concurrent write conflict remains fail-closed without reading stale full payload",async()=>{
 const old=sampleRow(slots([])),local=slots([[0,[item("new")],"Тема"]]);
 const mock=mockCloud(old);mock.setCASFailure();
 const result=await syncCloudWithTransport(local,syncBase(old),mock.transport);
 assert.equal(result.kind,"conflict");
 assert.deepEqual(mock.calls,["inspect","write"]);
 assert.deepEqual(mock.row(),old);
 assert.deepEqual(result.payload,local);
});
test("simultaneous independent changes still merge both article pools",async()=>{
 const first=sampleRow(slots([[0,[item("shared")],"Тема"]]));
 const local=slots([[0,[item("shared"),item("local")],"Тема"]]);
 const remote=sampleRow(slots([[0,[item("shared"),item("remote")],"Тема"]]),2);
 const mock=mockCloud(remote);
 const result=await syncCloudWithTransport(local,syncBase(first),mock.transport);
 assert.equal(result.kind,"merged");
 assert.deepEqual(mock.calls,["inspect","read","write"]);
 assert.deepEqual(mock.row().payload.slots[0].items.map(x=>x.id).sort(),["local","remote","shared"]);
});
test("legacy revision-only baseline reads once then gains server timestamp",async()=>{
 const row=sampleRow(slots([[0,[item("old")],"Тема"]]));
 const mock=mockCloud(row);
 const result=await syncCloudWithTransport(row.payload,{revision:row.revision,fingerprint:fingerprint(row.payload)},mock.transport);
 assert.equal(result.kind,"unchanged");
 assert.deepEqual(mock.calls,["read"]);
 assert.equal(result.baseline.updatedAt,row.updated_at);
 await syncCloudWithTransport(result.payload,result.baseline,mock.transport);
 assert.deepEqual(mock.calls,["read","inspect"]);
});
test("first connection creates when absent, never downloads on the next unchanged poll",async()=>{
 const local=slots([[0,[item("new")],"Тема"]]);
 const mock=mockCloud(null);
 const result=await syncCloudWithTransport(local,null,mock.transport);
 assert.equal(result.kind,"uploaded");
 assert.deepEqual(mock.calls,["read","write"]);
 await syncCloudWithTransport(result.payload,result.baseline,mock.transport);
 assert.deepEqual(mock.calls,["read","write","inspect"]);
});
test("recreated row with reused revision and different timestamp is not considered unchanged",async()=>{
 const old=sampleRow(slots([])),recreated=sampleRow(slots([[0,[item("new")],"Тема"]]),1,"recreated");
 const mock=mockCloud(recreated);
 const result=await syncCloudWithTransport(old.payload,syncBase(old),mock.transport);
 assert.equal(result.kind,"downloaded");
 assert.deepEqual(mock.calls,["inspect","read"]);
 assert.deepEqual(result.payload,recreated.payload);
});
test("transport probes/writes request only metadata and hidden background tabs skip polling",()=>{
 const net=readFileSync(new URL("./wReviewCloud.ts",import.meta.url),"utf8");
 const ui=readFileSync(new URL("./views/WReviewView.tsx",import.meta.url),"utf8");
 const probe=net.slice(net.indexOf("async function fetchCloudRevision"),net.indexOf("export async function writeCloud"));
 const write=net.slice(net.indexOf("export async function writeCloud"),net.indexOf("export async function syncCloudOnce"));
 assert.match(probe,/select:"revision,updated_at"/);
 assert.doesNotMatch(probe,/select:"[^"]*payload/);
 assert.match(write,/select=revision,updated_at/);
 assert.match(write,/select:"revision,updated_at"/);
 assert.match(write,/params.set\("updated_at","eq."\+expectedUpdatedAt\)/);
 assert.doesNotMatch(write,/select:"[^"]*payload/);
 assert.match(ui,/if\(!document.hidden\)void syncNow/);
 // A newer edit must abort before accepting unseen remote state.
 assert.ok(ui.indexOf("fingerprint(latestPayload)!==originalFingerprint")<
   ui.indexOf("baselineRef.current=outcome.baseline"));
 assert.ok(ui.indexOf("localStorage.setItem(accountKey(userId),JSON.stringify(before))")<
   ui.indexOf("syncCloudOnce(userId,payload,baselineRef.current,memo)"));
 assert.ok(ui.indexOf("localStorage.setItem(accountKey(userId),JSON.stringify(next))")<
   ui.indexOf("baselineRef.current=outcome.baseline"));
});

test("unchanged deterministic conflict never repeatedly fetches all three drafts",async()=>{
 const original=sampleRow(slots([[0,[item("a")],"Общая тема"]]));
 const local=structuredClone(original.payload),other=structuredClone(original.payload);
 local.slots[0].reviewText="Локальный итог";
 other.slots[0].reviewText="Другой итог";
 const remote=sampleRow(other,2),accepted=syncBase(original),mock=mockCloud(remote);
 let result=await syncCloudWithTransport(local,accepted,mock.transport);
 assert.equal(result.kind,"conflict");
 assert.ok(result.conflictMemo);
 assert.deepEqual(result.baseline,accepted);
 assert.deepEqual(result.payload,local);
 for(let i=0;i<95;i++){
  result=await syncCloudWithTransport(local,accepted,mock.transport,result.conflictMemo);
  assert.equal(result.kind,"conflict");
  assert.deepEqual(result.baseline,accepted);
  assert.equal(result.detail.includes("разные варианты итогового обзора"),true);
 }
 assert.deepEqual(mock.calls,["inspect","read",...Array(95).fill("inspect")]);
 assert.deepEqual(mock.row(),remote);
 // Remote changes (same revision but new timestamp), a local edit, or a
 // manual retry (no memo) must all perform reconciliation again.
 const edited=structuredClone(local);edited.slots[0].reviewText="Еще одна правка";
 await syncCloudWithTransport(edited,accepted,mock.transport,result.conflictMemo);
 assert.deepEqual(mock.calls.slice(-2),["inspect","read"]);
 mock.setRow(sampleRow(other,2,"replacement"));
 await syncCloudWithTransport(local,accepted,mock.transport,result.conflictMemo);
 assert.deepEqual(mock.calls.slice(-2),["inspect","read"]);
 await syncCloudWithTransport(local,accepted,mock.transport);
 assert.deepEqual(mock.calls.slice(-2),["inspect","read"]);
});
test("deterministic conflict without accepted baseline is memoized only in memory",async()=>{
 const local=slots([[0,[item("a")],"Тема"]]),other=structuredClone(local);
 local.slots[0].reviewText="Локально";other.slots[0].reviewText="Удаленно";
 const mock=mockCloud(sampleRow(other,2));
 const first=await syncCloudWithTransport(local,null,mock.transport);
 assert.equal(first.kind,"conflict");
 assert.ok(first.conflictMemo);
 const second=await syncCloudWithTransport(local,null,mock.transport,first.conflictMemo);
 assert.equal(second.kind,"conflict");
 assert.deepEqual(mock.calls,["read","inspect"]);
});
test("CAS and network failures are not memoized; explicit retry is wired to the button",async()=>{
 const old=sampleRow(slots([])),local=slots([[0,[item("new")],"Тема"]]);
 const mock=mockCloud(old);mock.setCASFailure();
 const result=await syncCloudWithTransport(local,syncBase(old),mock.transport);
 assert.equal(result.kind,"conflict");
 assert.equal(result.conflictMemo,undefined);
 await syncCloudWithTransport(local,syncBase(old),mock.transport,result.conflictMemo);
 assert.deepEqual(mock.calls,["inspect","write","inspect","write"]);
 const transport={...mock.transport,inspect:async()=>{throw Error("network")}};
 await assert.rejects(()=>syncCloudWithTransport(local,syncBase(old),transport),/network/);
 const ui=readFileSync(new URL("./views/WReviewView.tsx",import.meta.url),"utf8");
 assert.match(ui,/onClick=\{\(\)=>void syncNow\(true\)\}/);
 assert.match(ui,/conflictMemoRef.current\?\.userId===userId/);
});
