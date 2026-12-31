import {newscatcherPlans,newscatcherPaging,newscatcherQuery,PROTECTED_DOMAINS,splitNewscatcherPlan} from './newscatcher-scope.ts';
import {QUERY,ROLE_QUERY,type Source} from './core.ts';
import type {Run} from './providers.ts';
const equal=(a:unknown,b:unknown)=>{if(JSON.stringify(a)!==JSON.stringify(b))throw new Error(`Expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);};
const run={assistant_id:1,number:35,from_at:'2026-12-31T00:00:00Z',to_at:'2026-12-31T12:00:00Z',settings:{newscatcher_per_run:32}} as Run;
const account={family:'news-api',subscription:{credits_balance:1000,articles:{max_articles_per_page:40,max_pages:4,max_articles_per_query:200}}};
const sources:Source[]=[...PROTECTED_DOMAINS.map(domain=>({domain,name:domain,country:'FR'})),...Array.from({length:1057},(_,i)=>({domain:'publisher'+i+'.com',country:i<10?'OM':'GB',name:'Publisher '+i}))];
Deno.test('protected NC scope preserves original 11 root calls and every catalog domain exactly once',()=>{
 const {plans,warnings}=newscatcherPlans(run,sources,account);
 equal(warnings,[]);equal(plans.length,11);equal(plans[0].domains.length,62);
 equal(plans[0].domains.slice(0,5),PROTECTED_DOMAINS);
 equal(plans[0].query_mode,'protected');equal(plans.slice(1).every(p=>p.domains.length===100&&p.query_mode==='name'),true);
 equal([...new Set(plans.flatMap(p=>p.domains))].sort(),sources.map(s=>s.domain).sort());
 equal(plans[0].page_size,40);equal(plans[0].max_pages,4);
 equal(newscatcherQuery('name'),QUERY);
 const q=newscatcherQuery('protected');equal(q.includes(QUERY)&&q.includes(ROLE_QUERY)&&q.includes('président biélorusse'),true);equal(Array.from(q).length<=1000,true);
});
Deno.test('NC small credit budget rotates root groups and warns without changing quota',()=>{
 const covered=new Set<string>();
 for(let i=0;i<11;i++){
  const {plans,warnings}=newscatcherPlans({...run,number:i},sources,{...account,subscription:{credits_balance:5}});
  equal(plans.length,1);equal(plans[0].request_cap,1);equal(warnings.length,1);
  plans[0].domains.forEach(d=>covered.add(d));
 }
 equal(covered.size,sources.length);
 equal(newscatcherPlans(run,sources,{...account,subscription:{credits_balance:4}}).plans.length,0);
 equal(newscatcherPlans(run,sources,{family:'v3',subscription:{remaining_calls:11,max_page_size:60}}).plans.length,11);
});
Deno.test('NC paging freezes narrowed provider window and partitions all domains without overlap',()=>{
 const plan=newscatcherPlans(run,sources,account).plans[0];
 const found=newscatcherPaging(run,plan,{total_hits:220,total_pages:6,window:{from:'2026-12-31T01:00:00Z',to:'2026-12-31T10:00:00Z',clamped:true}},1,40);
 equal(found.total_pages,4);equal(found.truncated,true);equal(found.warnings.length,1);
 const parts=splitNewscatcherPlan(plan,found);
 equal(parts.length,2);equal(parts.flatMap(p=>p.domains),plan.domains);equal(parts[0].query_to,'2026-12-31T10:00:00Z');
 equal(parts[0].partition,'g0.0');equal(splitNewscatcherPlan(plan,{...found,page:2}),[]);
 equal(newscatcherPaging(run,plan,{total_hits:20,total_pages:1},1,40).next,false);
});

Deno.test('NC inconsistent echoed page, size or shifted subsequent window stops paging and subdivision',()=>{
 const plan=newscatcherPlans(run,sources,account).plans[0];
 const mismatch=newscatcherPaging(run,plan,{page:1,page_size:20,total_hits:220,total_pages:6},1,40);
 equal(mismatch.next,false);equal(mismatch.inconsistent,true);equal(splitNewscatcherPlan(plan,mismatch),[]);
 const shifted=newscatcherPaging(run,plan,{page:2,page_size:40,total_hits:220,total_pages:6,window:{from:run.from_at,to:'2026-12-31T11:00:00Z'}},2,40);
 equal(shifted.next,false);equal(shifted.inconsistent,true);equal(shifted.warnings.length,1);
});
