import {assertEquals,assertThrows} from 'jsr:@std/assert@1.0.14';
import {zipSync,strToU8} from 'npm:fflate@0.8.2';
import {compactGithubRows,matchingCompactArtifact,githubPublications} from './github.ts';
const bundle={name:'dashboard-bundle-l-monitor-177',id:100,workflow_run:{id:77}};
const side={name:'dashboard-index-l-monitor-177',id:101,workflow_run:{id:77},size_in_bytes:800,expired:false};
const rows=[{url:'https://example.org/a',document_id:'id-a',content_level:'METADATA'},
 {url:'https://example.org/a',document_id:'id-b',content_level:'FULL_TEXT'}];
const payload={schema_version:1,monitor_key:'lukashenko',run_number:177,bundle_artifact_id:100,row_count:2,rows};
const zip=(data:unknown)=>zipSync({'index.json':strToU8(JSON.stringify(data))});
Deno.test('pair compact index only with exact export run and bundle number',()=>{
 assertEquals(matchingCompactArtifact(bundle,[{...side,id:102,workflow_run:{id:78}},side]),side);
 assertEquals(matchingCompactArtifact(bundle,[{...side,id:99},{...side,expired:true},{...side,name:'dashboard-index-l-monitor-176'}]),undefined);
});
Deno.test('compact projection matches full ZIP projection in order',()=>{
 const full=zipSync({'publications.jsonl':strToU8(rows.map(r=>JSON.stringify({monitor_key:'lukashenko',document_id:r.document_id,publication:{url:r.url},provenance:{content_level:r.content_level}})).join('\n'))});
 const projected=githubPublications(full).map(r=>({url:r.publication.url,document_id:r.document_id,content_level:r.provenance?.content_level||'METADATA'}));
 assertEquals(compactGithubRows(zip(payload),bundle),projected);
 assertEquals(compactGithubRows(zip({...payload,rows:[],row_count:0}),bundle),[]);
});
Deno.test('invalid or wrong artifact index is rejected for ZIP fallback',()=>{
 for(const change of [{bundle_artifact_id:99},{run_number:176},{row_count:1},{schema_version:2},{monitor_key:'other'},{rows:[{url:1}],row_count:1}])assertThrows(()=>compactGithubRows(zip({...payload,...change}),bundle));
 assertThrows(()=>compactGithubRows(zipSync({'other.json':strToU8('{}')}),bundle));
});
