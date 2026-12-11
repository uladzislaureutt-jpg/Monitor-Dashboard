import {activeSource,activeSources,matchingDomains,recoverySources,SOURCE_FIELDS,sourcesForCandidates} from './catalog.ts';
import {sourceFor,Source} from './core.ts';
import type {Runtime} from './providers.ts';

function equal(a:unknown,b:unknown){
 if(JSON.stringify(a)!==JSON.stringify(b))throw new Error('mismatch '+JSON.stringify(a)+' != '+JSON.stringify(b));
}
const fixture=[
 {domain:'example.com',name:'Root',country:'US',enabled:true},
 {domain:'news.example.com',name:'Regional',country:'GB',enabled:true},
 {domain:'old.example.com',name:'Disabled',country:'US',enabled:false},
 {domain:'euronews.com',name:'English',country:'GB',enabled:true},
 {domain:'ru.euronews.com',name:'Russian',country:'RU',enabled:true},
 {domain:'other.org',name:'Other',country:'DE',enabled:true}
];
function fakeRuntime(){
 let reads=0,fail=false;
 const rows=fixture.map(r=>({...r}));
 const db={from:(table:string)=>{
  equal(table,'l_news_sources');
  let data=rows.slice();
  const response=()=>{reads++;return fail?{data:null,error:{message:'failed'}}:{data,error:null};};
  const q={
   select:(fields:string)=>{equal(fields,SOURCE_FIELDS);return q;},
   eq:(key:string,val:unknown)=>{data=data.filter(r=>(r as any)[key]===val);return q;},
   in:(key:string,vals:string[])=>{data=data.filter(r=>vals.includes((r as any)[key]));return q;},
   order:()=>q,
   range:(start:number,end:number)=>{const r=response();return Promise.resolve({...r,data:r.data?.slice(start,end+1)??null});},
   maybeSingle:()=>{const r=response();return Promise.resolve({...r,data:r.data?.[0]??null});},
   then:(resolve:(val:unknown)=>void)=>Promise.resolve(response()).then(resolve),
  };
  return q;
 }};
 return {rt:{db} as Runtime,rows,reads:()=>reads,fail:(v:boolean)=>{fail=v;}};
}
Deno.test('targeted lookup preserves exact/longest suffix, Euronews and disabled source rules',async()=>{
 const f=fakeRuntime();
 const urls=['https://www.example.com/a','https://deep.news.example.com/a','https://old.example.com/a','https://fr.euronews.com/a','https://ru.euronews.com/a','https://unknown.org/a','bad-url'];
 const all=await activeSources(f.rt),narrow=await sourcesForCandidates(f.rt,urls,['other.org']);
 equal(urls.map(url=>sourceFor(url,narrow)?.domain??null),urls.map(url=>sourceFor(url,all)?.domain??null));
 equal(urls.map(url=>sourceFor(url,narrow)?.domain??null),['example.com','news.example.com','example.com',null,'ru.euronews.com',null,null]);
 equal(narrow.some(s=>s.domain==='other.org'),true);
 equal((await activeSource(f.rt,'old.example.com'))??null,null);
 equal((await activeSource(f.rt,'news.example.com'))?.country,'GB');
});
Deno.test('empty results do not read catalogue; unusual domains and broad sets fall back safely',async()=>{
 const f=fakeRuntime();
 equal(await sourcesForCandidates(f.rt,[]),[]);equal(f.reads(),0);
 equal(matchingDomains(['https://www.deep.news.example.com/a']),['com','deep.news.example.com','example.com','news.example.com']);
 equal(matchingDomains(['http://[::1]/a']),null);
 const wide=Array.from({length:241},(_,i)=>'https://site'+i+'.org/a');
 equal((await sourcesForCandidates(f.rt,wide)).length,5);equal(f.reads(),1);
});
Deno.test('warm recovery cache coalesces reads, expires and does not cache errors',async()=>{
 const f=fakeRuntime();
 const [a,b]=await Promise.all([recoverySources(f.rt,100),recoverySources(f.rt,101)]);
 equal(a,b);equal(f.reads(),1);
 f.rows[0].enabled=false;
 equal((await activeSource(f.rt,'example.com'))??null,null);
 equal((await recoverySources(f.rt,200)).some(s=>s.domain==='example.com'),true);
 equal((await recoverySources(f.rt,30100)).some(s=>s.domain==='example.com'),false);
 equal(f.reads(),3);
 f.fail(true);let rejected=false;
 try{await recoverySources(f.rt,60200);}catch{rejected=true;}
 equal(rejected,true);f.fail(false);
 equal((await recoverySources(f.rt,60201)).length,4);equal(f.reads(),5);
});
