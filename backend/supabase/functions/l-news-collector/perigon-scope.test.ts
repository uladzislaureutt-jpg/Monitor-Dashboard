import {PERIGON_CATALOG_QUERY,PERIGON_MAX_URL,budgetedCatalogPlans,catalogDomains,directCatalogPlans,perigonCatalog,perigonURL,sourcePatterns} from './perigon-scope.ts';
import {searchPerigon} from './providers.ts';
import {QUERY,ROLE_QUERY,sha} from './core.ts';
import type {Runtime,Run,Job} from './providers.ts';
import catalog from '../../../../tests/fixtures/perigon-catalog-20261202.json' with {type:'json'};
const assert=(x:unknown)=>{if(!x)throw new Error('assertion failed');};
const equal=(a:unknown,b:unknown)=>{if(JSON.stringify(a)!==JSON.stringify(b))throw new Error(`Expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);};
const sources=catalog.map(s=>({...s,name:s.domain}));
const run={id:'run',number:19,assistant_number:19,assistant_id:1,from_at:'2026-12-01T10:22:00Z',to_at:'2026-12-02T12:22:00Z',
 settings:{countries:[...new Set(sources.map(s=>s.country))],perigon_per_run:8,perigon_reserve:10}} as Run;
function fixture(initial:any=null){
 let cache=initial;const updates:any[]=[],reservations:any[]=[];
 const rt={perigonKey:'secret-fixture',secret:()=>'',db:{from:()=>{
  const q:any={select:()=>q,eq:()=>q,maybeSingle:()=>({data:cache?{info:cache}:null}),
   upsert:(v:any)=>{cache=v.info;return {data:null};},update:(v:any)=>{updates.push(v);return q;},then:(resolve:any)=>resolve({data:null})};return q;
 },rpc:(name:string,args:any)=>{reservations.push({name,args});return {data:17};}}} as unknown as Runtime;
 return {rt,updates,reservations,cache:()=>cache};
}

Deno.test('the complete 1,062-source catalog is fenced before the API, including subdomains',()=>{
 const domains=catalogDomains(sources,run.settings.countries),plans=directCatalogPlans(run,domains);
 equal(domains.length,1062);assert(plans.length<=run.settings.perigon_per_run);
 equal(plans.flatMap(p=>p.source_domains),domains);
 for(const p of plans){const url=perigonURL(run,p),q=new URL(url).searchParams;
  assert(url.length<=PERIGON_MAX_URL);equal(q.get('source')?.split(','),sourcePatterns(p.source_domains));
  equal(q.get('sourceCountry'),null);equal(q.get('q'),PERIGON_CATALOG_QUERY);
  assert(q.get('q')?.includes(QUERY));assert(q.get('q')?.includes(ROLE_QUERY));
 }
});

Deno.test('manual country selection retains only its approved domains and does not approximate by geography',()=>{
 const domains=catalogDomains(sources,['CN','TR']);assert(domains.length>0);
 equal(domains,[...new Set(sources.filter(s=>['CN','TR'].includes(s.country)).map(s=>s.domain))].sort());
 const q=new URL(perigonURL(run,{source_domains:domains})).searchParams;
 equal(q.get('sourceCountry'),null);assert(q.has('source'));
});

Deno.test('empty, malformed or unrestricted scopes cannot send a paid request',async()=>{
 let calls=0;const old=globalThis.fetch;globalThis.fetch=async()=>{calls++;return Response.json({});};
 try{let error='';try{await searchPerigon(fixture().rt,{id:1,payload:{quota:{requestsUsed:0,requestLimit:150,maxPageSize:100}}} as Job,run);}catch(e){error=String(e);}
  assert(error.includes('perigon_catalog_scope_missing'));equal(calls,0);
  try{catalogDomains([{domain:'bbc.com&source=outside.test',country:'GB',name:'bad'}],['GB']);throw new Error('Must fail');}
  catch(e){assert(String(e).includes('invalid_catalog_domain'));}
 }finally{globalThis.fetch=old;}
});

Deno.test('an immutable private group freezes all approved root and subdomains in one combined query',async()=>{
 const f=fixture(),old=globalThis.fetch,calls:any[]=[];
 globalThis.fetch=async(url,init)=>{calls.push({url:String(url),method:init?.method});
  if(init?.method==='POST')return Response.json(JSON.parse(String(init.body)),{status:201});return Response.json([]);};
 try{const result=await perigonCatalog(f.rt,run,sources);equal(result.plans.length,1);equal(result.management_calls,2);equal(result.warnings,[]);
  equal(f.cache().patterns,2124);assert(result.plans[0].source_group);
  const u=new URL(perigonURL(run,result.plans[0]));assert(u.href.length<3000);equal(u.searchParams.get('source'),null);
  equal(u.searchParams.get('q'),PERIGON_CATALOG_QUERY);
  const cached=await perigonCatalog(f.rt,run,sources);equal(cached.management_calls,0);equal(calls.length,2);
  equal(cached.plans,result.plans);
 }finally{globalThis.fetch=old;}
});

Deno.test('a missing resolve result can be created and a concurrent create is verified before reuse',async()=>{
 const old=globalThis.fetch;let calls=0;const domains=catalogDomains(sources,run.settings.countries),patterns=sourcePatterns(domains);
 const name='monitor-l1-'+(await sha(patterns.join('\n'))).slice(0,16);
 globalThis.fetch=async(_url,init)=>{calls++;return calls===1?Response.json({}, {status:404}):init?.method==='POST'?Response.json({}, {status:409}):Response.json([{name,domains:patterns}]);};
 try{const result=await perigonCatalog(fixture().rt,run,sources);equal(result.plans.length,1);equal(result.management_calls,3);equal(result.warnings,[]);}
 finally{globalThis.fetch=old;}
});

Deno.test('denied group management falls back to exact domains and its denial is cached',async()=>{
 const f=fixture(),old=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;return Response.json({}, {status:403});};
 try{const result=await perigonCatalog(f.rt,run,sources);assert(result.plans.length>1);assert(result.plans.length<=8);
  equal(result.plans.flatMap(p=>p.source_domains),catalogDomains(sources,run.settings.countries));assert(result.warnings.length);
  for(const p of result.plans)assert(new URL(perigonURL(run,p)).searchParams.has('source'));
  const cached=await perigonCatalog(f.rt,run,sources);equal(calls,1);equal(cached.management_calls,0);
 }finally{globalThis.fetch=old;}
});

Deno.test('a private group with missing or extra publishers is never trusted',async()=>{
 const old=globalThis.fetch;
 globalThis.fetch=async(url,init)=>init?.method==='POST'?Response.json({name:JSON.parse(String(init.body)).name,domains:['outside.test']},{status:201}):Response.json([]);
 try{const result=await perigonCatalog(fixture().rt,run,sources);assert(result.plans.every(p=>!p.source_group));assert(result.warnings.length);}
 finally{globalThis.fetch=old;}
});

Deno.test('a transport failure refreshes account limits and keeps explicit publisher fences',async()=>{
 const old=globalThis.fetch;globalThis.fetch=()=>Promise.reject(new TypeError('transport'));
 try{const result=await perigonCatalog(fixture().rt,run,sources);equal(result.management_calls,1);assert(result.plans.length>1);}
 finally{globalThis.fetch=old;}
});

Deno.test('changing the selected catalog never reuses a broader cached group',async()=>{
 const old=globalThis.fetch,f=fixture();
 globalThis.fetch=async(_url,init)=>init?.method==='POST'?Response.json(JSON.parse(String(init.body)),{status:201}):Response.json([]);
 try{const all=await perigonCatalog(f.rt,run,sources),scoped=await perigonCatalog(f.rt,{...run,settings:{...run.settings,countries:['CN']}},sources);
  assert(all.plans[0].source_group!==scoped.plans[0].source_group);equal(scoped.domains,25);
 }finally{globalThis.fetch=old;}
});

Deno.test('a reduced budget rotates complete source groups rather than silently widening the search',()=>{
 const plans=directCatalogPlans(run,catalogDomains(sources,run.settings.countries));
 equal(budgetedCatalogPlans(plans,0,19),[]);equal(budgetedCatalogPlans(plans,8,19),plans);
 const covered=new Set<string>();for(let i=1;i<=plans.length;i++)for(const p of budgetedCatalogPlans(plans,2,i))covered.add(p.partition);
 equal(covered.size,plans.length);
});

Deno.test('filtered article calls preserve the original window, reservation and scope diagnostics',async()=>{
 const f=fixture(),old=globalThis.fetch;let calls=0;
 globalThis.fetch=async(url,init)=>{calls++;const u=new URL(String(url));assert(u.searchParams.has('source'));
  equal(u.searchParams.get('from'),run.from_at);equal(u.searchParams.get('to'),run.to_at);equal(u.searchParams.get('showReprints'),'true');
  assert(new Headers(init?.headers).has('x-api-key'));return Response.json({numResults:1,articles:[{url:'https://www.bbc.com/news/a',title:'Lukashenko speaks',source:{location:{country:'GB'}}}]});};
 try{const result=await searchPerigon(f.rt,{id:1,attempts:1,payload:{page:0,layer:'catalog',partition:'d0',source_domains:['bbc.com'],quota:{requestsUsed:63,requestLimit:150,maxPageSize:100,paginationLimit:300}}} as Job,run);
  equal(result.candidates.length,1);equal(result.next,false);equal(calls,1);
  equal(f.updates[0].details.catalog_only,true);equal(f.updates[0].details.source_domains,1);equal(f.updates[0].details.filter,'source');
  assert(!JSON.stringify(f.updates).includes('secret-fixture'));
 }finally{globalThis.fetch=old;}
});
