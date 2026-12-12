import {Run,Runtime,must,readPages} from './providers.ts';

export function effectiveTheNewsBudget(run:Run,account:any,usage:any[],jobs:any[],now=new Date()){
 const utcStart=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate())).getTime();
 const local=new Date(now.getTime()+3*3600000); // Europe/Minsk uses UTC+3.
 const dayStart=Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),local.getUTCDate())-3*3600000;
 const limits=account?.info?.limits??{},checkedAt=Date.parse(account?.updated_at||''),reset=Date.parse(limits.resetAt||'');
 const billed=usage.filter(u=>u.billable);
 const used=(from:number)=>billed.filter(u=>Date.parse(u.created_at)>=from).length;
 const accountLeft=reset>now.getTime()&&Number.isFinite(Number(limits.remaining))?
  Number(limits.remaining)-used(checkedAt):(Number(limits.limit)||25)-used(utcStart);
 const s=run.settings,available=s.thenews_enabled===false?0:Math.max(0,Math.floor(Math.min(
  Number(s.thenews_per_run)-billed.filter(u=>u.run_id===run.id).length,
  Number(s.thenews_daily_requests)-used(dayStart),Number(s.thenews_monthly_requests)-billed.length,
  accountLeft-Number(s.thenews_reserve))));
 const successful=new Map(usage.filter(u=>u.status===200).map(u=>[u.job_id,u.created_at]));
 const checked:Record<string,string>={};
 for(const job of jobs){const at=successful.get(job.id);if(at)for(const domain of job.payload.domains??[])if(!checked[domain]||at>checked[domain])checked[domain]=at;}
 return {available,checked};
}

export async function thenewsPlanBudget(rt:Runtime,run:Run){
 const result=await rt.db.rpc('l_news_thenews_plan_budget',{p_run:run.id});
 if(!result.error)return result.data;
 if(!['PGRST202','42883'].includes(result.error.code))throw new Error(result.error.message);
 // Compatible with installations awaiting the optional database read helper.
 // The existing reservation RPC remains the final atomic budget authority.
 const since=new Date(Date.now()-30*86400000).toISOString();
 const account=must(await rt.db.from('l_news_provider_state').select('info,updated_at').eq('provider','thenews').maybeSingle());
 const usage=await readPages<any>(rt.db.from('l_news_usage').select('run_id,job_id,billable,status,created_at').eq('provider','thenews').gte('created_at',since).order('id'));
 const jobs=await readPages<any>(rt.db.from('l_news_jobs').select('id,payload').eq('kind','thenews').gte('created_at',since).order('id'));
 return effectiveTheNewsBudget(run,account,usage,jobs);
}
