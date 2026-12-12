import {strFromU8,strToU8,unzipSync,zipSync} from 'npm:fflate@0.8.2';
import {filterWorldBundle} from './world-bundle.ts';
function equal(a:unknown,b:unknown){if(JSON.stringify(a)!==JSON.stringify(b))throw Error(JSON.stringify({a,b}));}
Deno.test('ZIP delta retains complete recovery checkpoint, hash and storyline references',async()=>{
  const hash='a'.repeat(64),bodyHash='b'.repeat(64);
  const manifest={monitor:{key:'world_trends'},files:{publications:'publications.jsonl',full_texts:'full_texts.jsonl',run_metrics:'run_metrics.json'}};
  const archive=zipSync({'manifest.json':strToU8(JSON.stringify(manifest)),
    'publications.jsonl':strToU8(JSON.stringify({document_id:'wt-doc:a',provenance:{delivery_sha256:hash}})+'\n'),
    'full_texts.jsonl':strToU8(JSON.stringify({document_id:'wt-doc:a',text:'Original body',text_sha256:bodyHash})+'\n'),
    'run_metrics.json':strToU8(JSON.stringify({final_publications:1,published_trend_history:[{id:'history'}]})),
    'trends.json':strToU8('[{"id":"current","articles":[{"id":"a"}]}]')});
  const outer=zipSync({'dashboard_bundle.zip':archive});
  const delta=unzipSync(await filterWorldBundle(outer,{documents:{'wt-doc:a':hash},full_texts:{'wt-doc:a':bodyHash}}));
  equal(strFromU8(delta['publications.jsonl']),'');equal(strFromU8(delta['full_texts.jsonl']),'');
  const metrics=JSON.parse(strFromU8(delta['run_metrics.json']));
  equal(metrics.cached_publications,{'wt-doc:a':hash});equal(metrics.published_trend_history,[{id:'history'}]);
  const actual=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(archive)))).map(v=>v.toString(16).padStart(2,'0')).join('');
  equal(metrics.full_checkpoint_sha256,actual);
  equal(strFromU8(delta['trends.json']),'[{"id":"current","articles":[{"id":"a"}]}]');
  const full=unzipSync(await filterWorldBundle(outer,{}));
  equal(JSON.parse(strFromU8(full['full_texts.jsonl'])).text,'Original body');
});
