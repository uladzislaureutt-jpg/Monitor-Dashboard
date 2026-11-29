import {strFromU8,strToU8,unzipSync,zipSync} from 'npm:fflate@0.8.2';
import {worldDelta,type WorldCache} from './world-delta.ts';

function boundedUnzip(bytes:Uint8Array) {
  let count=0,total=0;
  return unzipSync(bytes,{filter:file=>{
    count++;total+=file.originalSize;
    if(count>100 || total>96*1024*1024 || file.originalSize>64*1024*1024) throw Error('WORLD_ZIP_LIMIT');
    return true;
  }});
}

export async function filterWorldBundle(bytes:Uint8Array,cache:WorldCache) {
  const outer=boundedUnzip(bytes);
  const nested=Object.keys(outer).filter(k=>k.endsWith('dashboard_bundle.zip'));
  const archive=outer['manifest.json']?outer:nested.length===1?boundedUnzip(outer[nested[0]]):null;
  if(!archive) throw Error('WORLD_BUNDLE_MISSING');
  const read=(path:string)=>{
    if(!archive[path]) throw Error('WORLD_ENTRY_MISSING');
    return strFromU8(archive[path]);
  };
  const rows=(path:string)=>read(path).split('\n').filter(v=>v.trim()).map(v=>JSON.parse(v));
  const manifest=JSON.parse(read('manifest.json'));
  if(manifest.monitor?.key!=='world_trends') throw Error('WORLD_MONITOR_MISMATCH');
  const f=manifest.files;
  const delta=worldDelta(rows(f.publications),f.full_texts?rows(f.full_texts):[],JSON.parse(read(f.run_metrics)),cache);
  const original=outer['manifest.json']?bytes:outer[nested[0]];
  delta.metrics.full_checkpoint_sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(original)))).map(v=>v.toString(16).padStart(2,'0')).join('');
  archive[f.publications]=strToU8(delta.publications.map(v=>JSON.stringify(v)+'\n').join(''));
  if(f.full_texts) archive[f.full_texts]=strToU8(delta.fullTexts.map(v=>JSON.stringify(v)+'\n').join(''));
  archive[f.run_metrics]=strToU8(JSON.stringify(delta.metrics));
  return zipSync(archive,{level:6});
}
