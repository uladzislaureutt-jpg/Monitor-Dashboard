import {effectiveTheNewsBudget} from './discovery-budget.ts';
import type {Run} from './providers.ts';
const equal=(a:unknown,b:unknown)=>{if(JSON.stringify(a)!==JSON.stringify(b))throw new Error(`${JSON.stringify(a)} != ${JSON.stringify(b)}`);};
const run={id:'today',settings:{thenews_per_run:24,thenews_daily_requests:24,thenews_monthly_requests:720,thenews_reserve:1}} as Run;
Deno.test('The News expires yesterday headers and keeps the one-request reserve inside the 25-call account',()=>{
 const old={updated_at:'2026-12-05T16:21:00Z',info:{limits:{limit:25,remaining:10,resetAt:'2026-12-06T00:00:00Z'}}};
 equal(effectiveTheNewsBudget(run,old,[],[],new Date('2026-12-06T16:00:00Z')).available,24);
 const current={updated_at:'2026-12-06T16:21:00Z',info:{limits:{limit:25,remaining:10,resetAt:'2026-12-07T00:00:00Z'}}};
 equal(effectiveTheNewsBudget(run,current,[],[],new Date('2026-12-06T16:22:00Z')).available,9);
});
Deno.test('The News subtracts in-flight reservations and records only successful domain checks',()=>{
 const account={updated_at:'2026-12-06T16:21:00Z',info:{limits:{limit:25,remaining:10,resetAt:'2026-12-07T00:00:00Z'}}};
 const usage=[{run_id:'today',job_id:1,billable:true,status:200,created_at:'2026-12-06T16:20:00Z'},
  {run_id:'today',job_id:2,billable:true,status:0,created_at:'2026-12-06T16:21:10Z'}];
 const jobs=usage.map(u=>({id:u.job_id,payload:{domains:['s'+u.job_id+'.test']}}));
 equal(effectiveTheNewsBudget(run,account,usage,jobs,new Date('2026-12-06T16:22:00Z')),{available:8,checked:{'s1.test':'2026-12-06T16:20:00Z'}});
 equal(effectiveTheNewsBudget({...run,settings:{...run.settings,thenews_monthly_requests:2}},account,usage,jobs,new Date('2026-12-06T16:22:00Z')).available,0);
});
