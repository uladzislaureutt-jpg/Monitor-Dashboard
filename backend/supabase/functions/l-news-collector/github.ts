import {unzipSync,strFromU8} from 'npm:fflate@0.8.2';
import {urlKey,publisherArticleKey} from './core.ts';
import {Runtime,must,saveState} from './providers.ts';

export function githubPublications(bytes:Uint8Array){
 const outer=unzipSync(bytes,{filter:file=>file.originalSize<12000000&&(/(^|\/)publications\.jsonl$/.test(file.name)||/dashboard.*\.zip$/i.test(file.name))});
 let file=Object.entries(outer).find(([name])=>/(^|\/)publications\.jsonl$/.test(name))?.[1];
 if(!file){const nested=Object.entries(outer).filter(([name])=>/dashboard.*\.zip$/i.test(name));if(nested.length!==1)throw new Error('ambiguous_bundle_wrapper');
  const files=unzipSync(nested[0][1],{filter:f=>/(^|\/)publications\.jsonl$/.test(f.name)&&f.originalSize<8000000});file=Object.values(files)[0];}
 if(!file)throw new Error('publications_missing');
 return strFromU8(file).split('\n').filter(Boolean).map(line=>JSON.parse(line));
}

type IndexRow={url:string;document_id:string;content_level:string};
export function matchingCompactArtifact(bundle:any,list:any[]){
 const number=/^dashboard-bundle-l-monitor-(\d+)$/.exec(String(bundle.name))?.[1];
 if(!number||!Number.isSafeInteger(bundle.workflow_run?.id))return undefined;
 return list.filter(x=>!x.expired&&x.name==='dashboard-index-l-monitor-'+number
  &&x.workflow_run?.id===bundle.workflow_run.id&&Number.isSafeInteger(x.id)&&x.id>bundle.id
  &&Number.isFinite(x.size_in_bytes)&&x.size_in_bytes>0&&x.size_in_bytes<2000000)
  .sort((a,b)=>b.id-a.id)[0];
}
export function compactGithubRows(bytes:Uint8Array,bundle:any):IndexRow[]{
 if(bytes.length>=2000000)throw new Error('compact_archive_size');
 const files=unzipSync(bytes,{filter:f=>f.name==='index.json'&&f.originalSize<2000000});
 if(!files['index.json'])throw new Error('compact_index_missing');
 const data=JSON.parse(strFromU8(files['index.json']));
 const number=Number(/^dashboard-bundle-l-monitor-(\d+)$/.exec(String(bundle.name))?.[1]);
 if(!Number.isSafeInteger(number)||number<=0||!Number.isSafeInteger(bundle.id)||data.schema_version!==1
   ||data.monitor_key!=='lukashenko'||data.run_number!==number||data.bundle_artifact_id!==bundle.id
   ||!Array.isArray(data.rows)||data.rows.length>20000||data.row_count!==data.rows.length
   ||data.rows.some((r:any)=>!r||typeof r.url!=='string'||typeof r.document_id!=='string'||typeof r.content_level!=='string'))
  throw new Error('compact_index_contract');
 return data.rows;
}
async function downloadArtifact(a:any,headers:Record<string,string>,limit:number){
 if(a.size_in_bytes>limit)throw new Error('archive_size_limit');
 const r=await fetch(a.archive_download_url,{headers,signal:AbortSignal.timeout(20000)});
 if(!r.ok)throw new Error('download_'+r.status);
 const bytes=new Uint8Array(await r.arrayBuffer());
 if(bytes.length>limit)throw new Error('archive_size_limit');
 return bytes;
}
async function registerKnown(rt:Runtime,rows:any[]){
 const safe=[];for(const row of rows.slice(0,1000)){try{
  const url=urlKey(String(row.url||row.canonical_url||''));const uid=String(row.document_uid||row.document_id||'');
  if(!uid||uid.length>160)continue;
  const edition=publisherArticleKey(url);
  safe.push({canonical_url:url,document_uid:uid,origin:'github_bundle',content_level:String(row.content_level||'METADATA').slice(0,24),aliases:edition?[edition]:[],observed_at:new Date().toISOString()});
 }catch{/* skip malformed URL */}}
 if(!safe.length)return 0;
 // Preserve the identity first recorded centrally; all raw GitHub identities are
 // also mapped by canonical URL in the local importer.
 const unique=[...new Map(safe.map(r=>[r.canonical_url,r])).values()];
 // Large URL-based IN queries can be rejected mid-transfer by the REST gateway.
 // Keep every call small; retry only transient transport failures, preserving IDs.
 for(let i=0;i<unique.length;i+=40){
  const batch=unique.slice(i,i+40);
  let ok=false;
  for(let attempt=0;attempt<3&&!ok;attempt++){
   try{
    const existing=must(await rt.db.from('l_news_known_urls').select('canonical_url,document_uid').in('canonical_url',batch.map(r=>r.canonical_url)));
    const map=new Map(existing.map((x:any)=>[x.canonical_url,x.document_uid]));
    must(await rt.db.from('l_news_known_urls').upsert(batch.map(r=>({...r,document_uid:map.get(r.canonical_url)||r.document_uid})),{onConflict:'canonical_url'}));
    // If GitHub was temporarily unreachable, the API assistant may already
    // have published these exact URLs. Revoke its redundant cards on recovery.
    must(await rt.db.rpc('l_news_reconcile_github_urls',{p_urls:batch.map(r=>r.canonical_url)}));
    ok=true;
   }catch(error){
    if(attempt===2)throw error;
    await new Promise(resolve=>setTimeout(resolve,350*(attempt+1)));
   }
  }
 }
 return unique.length;
}
export async function indexGithub(rt:Runtime){
 const token=rt.secret('GITHUB_L_MONITOR_TOKEN');if(!token)return {warnings:['GitHub-индекс: ключ недоступен'],indexed:0};
 const headers={authorization:'Bearer '+token,accept:'application/vnd.github+json','user-agent':'Monitor-L-News-Pilot'};
 const previous=must(await rt.db.from('l_news_provider_state').select('info').eq('provider','github_index').maybeSingle())?.info||{};
 const seen=new Set<number>(previous.artifacts||[]);
 const response=await fetch('https://api.github.com/repos/vladreuth-cmd/M-Trouble/actions/artifacts?per_page=100',{headers,signal:AbortSignal.timeout(15000)});
 if(!response.ok)return {warnings:['GitHub-индекс: HTTP '+response.status],indexed:0};
 const list=(await response.json()).artifacts||[];
 const artifacts=list.filter((a:any)=>!a.expired&&/^dashboard-bundle-l-monitor-\d+$/.test(a.name)).sort((a:any,b:any)=>b.id-a.id).slice(0,3);
 let indexed=0;const warnings=[];
 for(const a of artifacts){if(seen.has(a.id))continue;try{
  let rows:IndexRow[]|undefined;
  const compact=matchingCompactArtifact(a,list);
  if(compact){try{
   rows=compactGithubRows(await downloadArtifact(compact,headers,2000000),a);
  }catch(error){warnings.push('GitHub-индекс: резерв ZIP для '+a.name+' ('+(error instanceof Error?error.message.slice(0,80):'error')+')');}}
  if(rows===undefined){
   const publications=githubPublications(await downloadArtifact(a,headers,12000000));
   if(publications.some(r=>r.monitor_key!=='lukashenko'))throw new Error('unexpected_monitor');
   rows=publications.map(r=>({url:r.publication.url,document_id:r.document_id,content_level:r.provenance?.content_level||'METADATA'}));
  }
  for(let i=0;i<rows.length;i+=200)indexed+=await registerKnown(rt,rows.slice(i,i+200));
  seen.add(a.id);
 }catch(error){warnings.push('GitHub-индекс: '+a.name+' ('+(error instanceof Error?error.message.slice(0,100):'error')+')');}}
 await saveState(rt,'github_index',{artifacts:[...seen].slice(-200),indexed_last:indexed});return {indexed,warnings};
}
