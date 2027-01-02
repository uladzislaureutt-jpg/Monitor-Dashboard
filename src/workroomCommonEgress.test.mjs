import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { listWorkroomMessages, listWorkroomConversation } from "./workroom.ts";

const key = "monitor-workroom-network-session-v1";
const config = {url:"https://fixture.invalid", anonKey:"publishable-test", roomKey:"common"};
const user = "c1464eee-79bf-4f85-914c-2424753b93cd", peer="b342ee72-28ee-421f-844f-cead895edcc9";
const session = {accessToken:"offline-access",refreshToken:"offline-refresh",userId:user,expiresAt:Date.now()+3_600_000,email:"test@example.invalid"};
const id=n=>"70000000-0000-4000-8000-"+String(n).padStart(12,"0");
const row=(n,ver="000001")=>({id:id(n),room_key:"common",kind:"note",author_id:user,author_name:"A",text:"пример ".repeat(250),publication_title:null,publication_url:null,pinned:false,created_at:"2027-01-02T00:00:00.000000+00:00",updated_at:"2027-01-02T00:00:00."+ver+"+00:00"});
const copy=x=>structuredClone(x);
function fixture(rows) {
  const state=new Map([[key,JSON.stringify(session)]]), calls=[], sizes=[];
  const old={fetch:globalThis.fetch,storage:Object.getOwnPropertyDescriptor(globalThis,"localStorage")};
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:k=>state.get(k)??null,setItem:(k,v)=>state.set(k,v),removeItem:k=>state.delete(k)}});
  const f={rows:copy(rows),status:200,after:null,malformed:false};
  globalThis.fetch=async(url,init)=>{
    const u=new URL(url); assert.equal(u.origin,config.url);
    const select=u.searchParams.get("select");
    const meta=select==="id,updated_at"; calls.push({path:u.pathname,meta,select,scope:u.searchParams.get("room_key"),order:u.searchParams.get("order"),limit:u.searchParams.get("limit"),token:init.headers.Authorization,cache:init.cache});
    const data=meta?(f.malformed?[{id:"bad"}]:f.rows.map(({id,updated_at})=>({id,updated_at}))):copy(f.rows);
    const payload=JSON.stringify(f.status===200?data:{message:"not allowed"}); sizes.push(Buffer.byteLength(payload));
    if (f.after) {const after=f.after; f.after=null;after();}
    return new Response(payload,{status:f.status,headers:{"Content-Type":"application/json"}});
  };
  return Object.assign(f,{calls,sizes,state,read:(prior,c=config,s=session,signal)=>listWorkroomMessages(c,s,signal,prior),done(){
    globalThis.fetch=old.fetch;
    if(old.storage)Object.defineProperty(globalThis,"localStorage",old.storage);else delete globalThis.localStorage;
  }});
}
test("100 common messages: each of 180 unchanged foreground checks is authenticated metadata, no texts", async()=>{
  const f=fixture(Array.from({length:100},(_,i)=>row(101-i)));
  try{
    const first=await f.read();assert.ok(first.snapshot);let next=first;
    for(let i=0;i<180;i++) next=await f.read(next.snapshot);
    assert.equal(next.messages,first.messages);assert.equal(f.calls.length,181);
    assert.equal(f.calls.filter(c=>!c.meta).length,1);
    assert.ok(f.calls.every(c=>c.token==="Bearer offline-access"&&c.scope==="eq.common"&&c.order==="created_at.desc,id.desc"&&c.limit==="100"&&c.cache==="no-store"));
    assert.ok(f.sizes[1]<f.sizes[0]/10);
  }finally{f.done();}
});
test("microsecond edit, pin, delete+replace (same count), reorder, empty and manual refresh",async()=>{
  const f=fixture([row(3),row(2)]);try{
    let n=await f.read();f.rows[1]={...f.rows[1],updated_at:row(2,"000002").updated_at,text:"edit",pinned:true};
    n=await f.read(n.snapshot);assert.equal(n.messages[1].text,"edit");assert.equal(n.messages[1].pinned,true);
    f.rows=[row(4),f.rows[1]];n=await f.read(n.snapshot);assert.deepEqual(n.messages.map(m=>m.id),[id(4),id(2)]);
    f.rows.reverse();n=await f.read(n.snapshot);assert.equal(n.messages[0].id,id(2));
    f.rows=[];n=await f.read(n.snapshot);assert.deepEqual(n.messages,[]);await f.read(n.snapshot);
    await f.read(null);
    assert.deepEqual(f.calls.map(c=>c.meta),[false,true,false,true,false,true,false,true,false,true,false]);
  }finally{f.done();}
});
test("scope includes room, key, login and token; no cache is seeded from disk",async()=>{
  const f=fixture([row(1)]);try{
    const first=await f.read();await f.read(first.snapshot,{...config,roomKey:"other"});
    await f.read(first.snapshot,{...config,anonKey:"another-app"});
    const other={...session,userId:peer,accessToken:"other-session"};f.state.set(key,JSON.stringify(other));
    await f.read(first.snapshot,config,other);
    const newLogin={...session,accessToken:"new-login"};f.state.set(key,JSON.stringify(newLogin));await f.read(first.snapshot,config,newLogin);
    await f.read(null,config,newLogin);assert.ok(f.calls.every(c=>!c.meta));
  }finally{f.done();}
});
test("a denial, transport failure, logout during probe or abort never returns the prior bodies",async()=>{
  const f=fixture([row(1)]);try{
    const first=await f.read();
    for(const status of [403,503]){f.status=status;await assert.rejects(f.read(first.snapshot),new RegExp("WORKROOM_"+status));}
    f.status=200;f.after=()=>f.state.delete(key);await assert.rejects(f.read(first.snapshot),{name:"AbortError"});
    f.state.set(key,JSON.stringify(session));const c=new AbortController();f.after=()=>c.abort();
    await assert.rejects(f.read(first.snapshot,config,session,c.signal),{name:"AbortError"});
    assert.equal(f.calls.filter(q=>!q.meta).length,1);
  }finally{f.done();}
});
test("malformed manifest triggers full recheck; race seeds from actual body data",async()=>{
  const f=fixture([row(1)]);try{
    const first=await f.read();f.malformed=true;const same=await f.read(first.snapshot);assert.equal(f.calls.at(-1).meta,false);
    f.malformed=false;f.rows=[row(2)];f.after=()=>{f.rows=[row(3)]};
    const next=await f.read(same.snapshot);assert.equal(next.messages[0].id,id(3));
    await f.read(next.snapshot);assert.equal(f.calls.at(-1).meta,true);
    f.rows=[{...row(4),updated_at:null}];const bad=await f.read(next.snapshot);assert.equal(bad.snapshot,null);
    await f.read(bad.snapshot);assert.equal(f.calls.at(-1).meta,false);
  }finally{f.done();}
});
test("private conversation still reads bodies; no new body cache for it; focus and unread polling preserved",async()=>{
 const f=fixture([row(1)]);try {
  await listWorkroomConversation(config,session,peer,new AbortController().signal);
  assert.equal(f.calls[0].path,"/rest/v1/workroom_private_messages");assert.match(f.calls[0].select,/text/);
  const ui=readFileSync(new URL("./components/WorkroomDrawer.tsx",import.meta.url),"utf8");
  assert.match(ui,/open \? 20_000 : 2 \* 60_000/);assert.match(ui,/await listWorkroomUnread\(config, activeSession, signal\)/);
  assert.match(ui,/silent \? commonFeed\.current : null/);
 }finally{f.done();}
});
