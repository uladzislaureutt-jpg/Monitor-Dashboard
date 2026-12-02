import {PERIGON_CATALOG_QUERY,PERIGON_MAX_URL,budgetedCatalogPlans,catalogDomains,directCatalogPlans,perigonCatalog,perigonURL,sourcePatterns,splitPerigonPlan} from './perigon-scope.ts';
import {searchPerigon} from './providers.ts';
import {QUERY,ROLE_QUERY} from './core.ts';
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

Deno.test('catalog scoping uses explicit filters without provider-management calls',async()=>{
 const old=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;throw new Error('No provider call during planning');};
 try{const result=await perigonCatalog(fixture().rt,run,sources);equal(result.management_calls,0);equal(calls,0);
  equal(result.plans.length,3);equal(result.domains,1062);
  equal(result.plans.flatMap(p=>p.source_domains),catalogDomains(sources,run.settings.countries));
 }finally{globalThis.fetch=old;}
});

Deno.test('a publisher root retains known separately indexed 24 Kanal subdomains',()=>{
 const q=new URL(perigonURL(run,{source_domains:['news.yahoo.com','24tv.ua']})).searchParams;
 equal(q.get('source'),'news.yahoo.com,24tv.ua,*.24tv.ua');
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

Deno.test('an overfull first page splits only its approved domains into disjoint smaller searches',()=>{
 const parent=directCatalogPlans(run,catalogDomains(sources,run.settings.countries))[0];
 const parts=splitPerigonPlan(parent,439,0,300);equal(parts.length,2);
 equal(parts.flatMap(p=>p.source_domains),parent.source_domains);
 assert(parts[0].partition!==parts[1].partition);assert(parts.every(p=>p.page===0&&perigonURL(run,p).length<=PERIGON_MAX_URL));
 equal(splitPerigonPlan(parent,300,0,300),[]);equal(splitPerigonPlan(parent,439,1,300),[]);
 equal(splitPerigonPlan({...parent,source_domains:['ansa.it']},439,0,300),[]);
});
