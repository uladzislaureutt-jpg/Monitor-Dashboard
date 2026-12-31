import {workOne} from './worker.ts';
import {discoveryJobKey} from './discovery.ts';
import type {Job,Run,Runtime} from './providers.ts';
const equal=(a:unknown,b:unknown)=>{if(JSON.stringify(a)!==JSON.stringify(b))throw new Error(`Expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);};
const base={id:'r',assistant_id:2,status:'processing',from_at:'2026-11-25T00:00:00Z',to_at:'2026-11-26T02:00:00Z',settings:{countries:['DE','PL','RU'],candidate_limit:1200,thenews_per_run:70,thenews_pages_per_query:8}} as Run;
Deno.test('an article already delivered by GitHub stays known when the API discovers a renamed Tagesspiegel URL',async()=>{
 const original=globalThis.fetch;let editionLookups=0,inserted=0;
 const rt={secret:()=> 'fixture',db:{rpc:(name:string)=>({data:name.includes('rate_slot')?0:17}),from:(table:string)=>{
  let edition=false;let domains:string[]=[];
  const q:any={select:()=>q,eq:()=>q,in:(key:string,values:string[])=>{equal(key,'domain');domains=values;return q;},order:()=>q,limit:()=>q,contains:(_key:string,values:string[])=>{equal(values,['edition:tagesspiegel.de:16322662']);edition=true;editionLookups++;return q;},
   range:()=>({data:[{domain:'tagesspiegel.de',country:'DE'}]}),single:()=>({data:{...base,settings:{...base.settings,currents_per_run:4}}}),
   maybeSingle:()=>({data:table==='l_news_known_urls'&&edition?{document_uid:'github-original',origin:'github_bundle'}:null}),
   update:()=>q,upsert:()=>q,insert:()=>{inserted++;throw new Error('Known article must not create a new item');},
   then:(resolve:any)=>resolve({data:table==='l_news_sources'?(domains.includes('tagesspiegel.de')?[{domain:'tagesspiegel.de',country:'DE'}]:[]):table==='l_news_observations'?[{id:1}]:[],count:0}),
  };return q;
 }}} as Runtime;
 globalThis.fetch=async()=>Response.json({news:[{id:'provider-revision',title:'Lukaschenko',url:'https://tagesspiegel.de/politik/renamed-headline-16322662.html',published:'2026-11-25T12:00:00Z'}]});
 try{const result=await workOne(rt,{id:1,run_id:'r',kind:'currents',payload:{language:'de',page:1}} as Job);equal(result.known,1);equal(result.new_to_index,0);equal(editionLookups,1);equal(inserted,0);}
 finally{globalThis.fetch=original;}
});

function fixture(run:Run,sources:any[]=[],initialJobs=1){
 const scheduled:any[]=[],records:any[]=[];
 const rt={secret:()=> 'fixture',db:{rpc:(name:string)=>({data:name.includes('rate_slot')?0:17}),from:(table:string)=>{
  let patch:any;let domains:string[]=[];
  const query:any={select:()=>query,eq:()=>query,in:(key:string,values:string[])=>{equal(key,'domain');domains=values;return query;},order:()=>query,
   single:()=>({data:run}),range:()=>({data:sources}),
   update:(value:any)=>{patch=value;return query;},
   upsert:(value:any)=>{if(!scheduled.some(row=>row.dedupe_key===value.dedupe_key))scheduled.push(value);return {data:null};},
   then:(resolve:any)=>{if(patch)records.push(patch);resolve({data:table==='l_news_sources'?sources.filter(s=>domains.includes(s.domain)):[],count:table==='l_news_jobs'?initialJobs+scheduled.length:0});},
  };return query;
 }}} as Runtime;
 return {rt,scheduled,records};
}

Deno.test('worker retrieves all 16 The News hits across six pages after unproductive early pages',async()=>{
 const original=globalThis.fetch,requested:number[]=[],f=fixture(base);
 const root={group:20,domains:['catalog.test'],page:1};
 const queue:any[]=[root];
 globalThis.fetch=async url=>{const page=Number(new URL(String(url)).searchParams.get('page'));requested.push(page);
  return Response.json({meta:{found:16,limit:3},data:Array.from({length:page===6?1:3},(_,i)=>({uuid:`${page}-${i}`,url:`https://outside-catalog.test/${page}/${i}`,title:'Lukashenko'}))});};
 try{
  for(let i=0;i<queue.length;i++){
   const before=f.scheduled.length;
   const result=await workOne(f.rt,{id:i+1,kind:'thenews',run_id:'r',payload:queue[i]} as Job);
   equal(result.new_to_index,0);
   queue.push(...f.scheduled.slice(before).map(row=>row.payload));
  }
  equal(requested,[1,2,3,4,5,6]);equal(f.records.length,6);
  equal(f.scheduled.every(row=>row.dedupe_key===discoveryJobKey('r','thenews',row.payload)),true);
 }finally{globalThis.fetch=original;}
});

Deno.test('worker replaces oversized parent paging with every disjoint child group when budget allows',async()=>{
 const original=globalThis.fetch;
 const sources=Array.from({length:40},(_,i)=>({domain:`s${i}.test`,country:i<20?'RU':i<30?'DE':'PL'}));
 const f=fixture(base,sources),payload={group:0,domains:sources.map(s=>s.domain),page:1};
 globalThis.fetch=async()=>Response.json({meta:{found:100,limit:3},data:Array.from({length:3},(_,i)=>({uuid:String(i),url:'https://outside-catalog.test/'+i,title:'Lukashenko'}))});
 try{
  const result=await workOne(f.rt,{id:1,kind:'thenews',run_id:'r',payload} as Job);
  equal(result.split,true);equal(f.scheduled.length,4);
  equal(f.scheduled.every(row=>row.payload.page===1&&row.payload.domains.length===10),true);
  equal(f.scheduled[0].payload.domains[0],'s20.test');
  equal(f.scheduled.flatMap(row=>row.payload.domains).sort(),payload.domains.sort());
 }finally{globalThis.fetch=original;}
});

Deno.test('worker keeps parent coverage when all split children cannot fit, then stops at the run ceiling',async()=>{
 const original=globalThis.fetch;
 const sources=Array.from({length:40},(_,i)=>({domain:`s${i}.test`,country:'DE'}));
 const run={...base,settings:{...base.settings,thenews_per_run:2}},f=fixture(run,sources);
 globalThis.fetch=async()=>Response.json({meta:{found:100,limit:3},data:Array.from({length:3},(_,i)=>({uuid:String(i),url:'https://outside-catalog.test/'+i,title:'Lukashenko'}))});
 try{
  const payload={group:0,domains:sources.map(s=>s.domain),page:1};
  equal((await workOne(f.rt,{id:1,kind:'thenews',run_id:'r',payload} as Job)).split,false);
  equal(f.scheduled.length,1);equal(f.scheduled[0].payload.page,2);equal(f.scheduled[0].payload.domains,payload.domains);
  await workOne(f.rt,{id:2,kind:'thenews',run_id:'r',payload:f.scheduled[0].payload} as Job);
  equal(f.scheduled.length,1);
 }finally{globalThis.fetch=original;}
});

Deno.test('Perigon partitions an overfull source group only when both children fit the existing budget',async()=>{
 const original=globalThis.fetch;
 const payload={page:0,layer:'catalog',partition:'d0',source_domains:['ansa.it','aif.ru','news.yahoo.com','fakt.pl'],quota:{requestsUsed:63,requestLimit:150,maxPageSize:100,paginationLimit:300}};
 globalThis.fetch=async()=>Response.json({numResults:439,articles:Array.from({length:100},(_,i)=>({articleId:String(i),url:'https://outside-catalog.test/'+i,title:'Lukashenko'}))});
 try{for(const [limit,expected] of [[8,'split'],[4,'page'],[3,'stop']] as const){
  const run={...base,assistant_id:1,settings:{...base.settings,perigon_per_run:limit,perigon_reserve:10}},f=fixture(run,[],3);
  const result=await workOne(f.rt,{id:1,kind:'perigon',run_id:'r',payload} as Job);
  if(expected==='split'){
   equal(result.split,true);equal(f.scheduled.length,2);
   equal(f.scheduled.flatMap(j=>j.payload.source_domains),payload.source_domains);
   equal(f.scheduled.map(j=>j.payload.partition),['d0.0','d0.1']);
  }else if(expected==='page'){
   equal(result.split,false);equal(f.scheduled.length,1);equal(f.scheduled[0].payload.page,1);
  }else{equal(f.scheduled.length,0);equal(result.warnings?.some((s:string)=>s.includes('бюджет запросов')),true);}
 }}finally{globalThis.fetch=original;}
});

Deno.test('helper1 NC actual worker observes subscription page size and splits truncated protected group within cap',async()=>{
 const original=globalThis.fetch,requests:any[]=[],f=fixture({...base,assistant_id:1,settings:{...base.settings,newscatcher_per_run:3}});
 globalThis.fetch=async(url,init)=>{requests.push({url:String(url),...JSON.parse(String(init?.body))});return Response.json({articles:[],total_hits:200,total_pages:10,window:{from:base.from_at,to:base.to_at}});};
 try{
  const payload={page:1,page_size:20,max_pages:2,max_query_articles:40,request_cap:3,domains:['swissinfo.ch','theprint.in'],group:0,query_mode:'protected',family:'news-api'};
  const result=await workOne(f.rt,{id:1,run_id:'r',kind:'newscatcher',payload,attempts:1});
  equal(requests.length,1);equal(requests[0].page_size,20);equal(requests[0].sources,payload.domains);
  equal(requests[0].search_in,['title_body','title_body_translated']);equal(requests[0].q.includes('président biélorusse'),true);
  equal(result.split,true);equal(result.truncated,true);equal(f.scheduled.length,2);
  equal(f.scheduled.map(row=>row.payload.domains).flat(),payload.domains);
  equal(f.scheduled.map(row=>row.payload.query_to),[base.to_at,base.to_at]);
  equal(f.records[0].details.page_size,20);
 }finally{globalThis.fetch=original;}
});
Deno.test('helper1 NC worker respects cap and flags unread pages',async()=>{
 const original=globalThis.fetch,f=fixture({...base,assistant_id:1,settings:{...base.settings,newscatcher_per_run:1}});
 globalThis.fetch=async()=>Response.json({articles:[],total_hits:100,total_pages:5});
 try{
  const result=await workOne(f.rt,{id:1,run_id:'r',kind:'newscatcher',payload:{page:1,page_size:20,max_pages:2,request_cap:1,domains:['swissinfo.ch','theprint.in'],group:0},attempts:1});
  equal(f.scheduled.length,0);equal(result.warnings.length,1);
 }finally{globalThis.fetch=original;}
});
