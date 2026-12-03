import {strFromU8,unzipSync} from 'npm:fflate@0.8.2';

const cache=new Map<string,{at:number;value:unknown}>();
export function statusFromReportZip(bytes:Uint8Array){
 if(bytes.byteLength>8*1024*1024)throw Error('WORLD_STATUS_ZIP_LIMIT');
 let count=0,total=0;
 const files=unzipSync(bytes,{filter:file=>{count++;total+=file.originalSize;if(count>32||total>16*1024*1024||file.originalSize>8*1024*1024)throw Error('WORLD_STATUS_SIZE_LIMIT');return /(^|\/)report\.json$/.test(file.name);}});
 const names=Object.keys(files);if(names.length!==1)throw Error('WORLD_STATUS_REPORT_MISSING');
 return sanitizeWorldStatus(JSON.parse(strFromU8(files[names[0]])).budget_status);
}

export function sanitizeWorldStatus(value:any){
 if(value==null)return null;
 if(value.version!==1||value.monitor_key!=='world_trends'||!Number.isFinite(Date.parse(value.checked_at))||!Array.isArray(value.rows)||value.rows.length<1||value.rows.length>20)throw Error('WORLD_STATUS_INVALID');
 const number=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1e12?v:null;
 const at=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v))?v:null;
 const rows=value.rows.map((row:any)=>{
  if(typeof row.key!=='string'||row.key.length>80||typeof row.label!=='string'||row.label.length>120||!['credits','requests','tokens','neurons','calls'].includes(row.unit))throw Error('WORLD_STATUS_ROW');
  return {key:row.key,label:row.label,unit:row.unit,day_used:number(row.day_used),day_limit:number(row.day_limit),day_remaining:number(row.day_remaining),month_used:number(row.month_used),month_limit:number(row.month_limit),month_remaining:number(row.month_remaining),account_remaining:number(row.account_remaining),reserve:number(row.reserve),provider_daily_requests_remaining:number(row.provider_daily_requests_remaining),account_checked_at:at(row.account_checked_at),reset_timezone:row.reset_timezone==='UTC'?'UTC':'Europe/Minsk'};
 });
 const last=value.last_analysis;
 const last_analysis=last&&typeof last.status==='string'?{at:at(last.at),status:last.status.slice(0,80),production_run_number:number(last.production_run_number),trends:number(last.trends),healthy_sources:number(last.healthy_sources),configured_sources:number(last.configured_sources),lead_translation:last.lead_translation?{pending:number(last.lead_translation.pending)}:undefined}:null;
 return {version:1,monitor_key:'world_trends',checked_at:value.checked_at,month_period:'rolling_30_days',rows,last_analysis};
}

export async function loadWorldStatus(repo:string,token:string,artifactId:number,fetcher:typeof fetch=fetch){
 const key=`${repo}:${artifactId}`;const hit=cache.get(key);
 if(hit&&Date.now()-hit.at<600000)return hit.value;
 const response=await fetcher(`https://api.github.com/repos/${repo}/actions/artifacts/${artifactId}/zip`,{headers:{Authorization:`Bearer ${token}`,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'}});
 if(!response.ok)throw Error(`WORLD_STATUS_DOWNLOAD_${response.status}`);
 const length=Number(response.headers.get('content-length')||0);if(length>8*1024*1024)throw Error('WORLD_STATUS_ZIP_LIMIT');
 const value=statusFromReportZip(new Uint8Array(await response.arrayBuffer()));
 if(cache.size>20)cache.clear();cache.set(key,{at:Date.now(),value});return value;
}
