import {cardValidationIssues,translateCard,validRussianCard} from './translation.ts';
import {missingSourceNumbers} from './translation-numbers.ts';
import type {Runtime,Job} from './providers.ts';
const assert=(x:unknown)=>{if(!x)throw new Error('assertion failed');};
const equal=(a:unknown,b:unknown)=>{if(JSON.stringify(a)!==JSON.stringify(b))throw new Error(`Expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);};

Deno.test('normal Russian numeral inflections and duration compounds preserve the source quantity',()=>{
 const rows=[['3-day visit','трёхдневный визит'],['3-day visit','трехдневного визита'],['2-year agreement','двухлетнее соглашение'],
  ['5-hour meeting','пятичасовая встреча'],['21-day visit','двадцатиоднодневный визит'],['23 projects','двадцать три проекта'],
  ['35 projects in 2026','тридцать пять проектов в 2026 году'],['2 astronauts','два астронавта'],['2 astronauts','с двумя астронавтами'],
  ['85 years','восемьдесят пять лет'],['2000 people','две тысячи человек'],['1500 people','одна тысяча пятьсот человек'],['1500 people','1 тысяча 500 человек'],['1500000 people','1 миллион 500 тысяч человек']];
 for(const [source,target] of rows)equal(missingSourceNumbers(source,target),[]);
});

Deno.test('decimal, scale and thousands typography preserve values without floating-point rounding',()=>{
 for(const [source,target] of [['1,500 people','1500 человек'],['1.5 million people','1,5 миллиона человек'],
  ['3 million people','три миллиона человек'],['20,000,000 people','20 000 000 человек'],
  ['9007199254740993 people','9007199254740993 человек']])equal(missingSourceNumbers(source,target),[]);
 assert(missingSourceNumbers('9007199254740993 people','9007199254740992 человек').length);
});

Deno.test('changed quantities, missing years and fabricated duration values remain rejected',()=>{
 for(const [source,target] of [['3-day visit','двухдневный визит'],['23 projects','три проекта'],
  ['35 projects in 2026','тридцать пять проектов'],['2000 people','две тысячи пятьсот человек'],['2000 people','2 тысячи 500 человек'],['2000 people','две тысячи 500 человек'],
  ['1.5 million people','1,6 миллиона человек'],['2026.12.02','встреча 2 декабря']])assert(missingSourceNumbers(source,target).length);
 equal(cardValidationIssues('3-day visit',{title_ru:'Двухдневный визит президента',excerpt_ru:'Переговоры о сотрудничестве.'}),['missing_source_number:3']);
});

Deno.test('translation schema and Russian-language checks are preserved',()=>{
 assert(!validRussianCard('3-day visit',{title_ru:'Visit for 3 days',excerpt_ru:''}));
 assert(!validRussianCard('3-day visit',{title_ru:'Председник током тродневне посете',excerpt_ru:''}));
 assert(!validRussianCard('3-day visit',{title_ru:'Трёхдневный визит'}));
 assert(validRussianCard('3-day visit',{title_ru:'Трёхдневный визит президента',excerpt_ru:'Переговоры о сотрудничестве.'}));
});

function fixture(){const updates:any[]=[],routes:string[]=[];
 const rt={secret:(...names:string[])=>names.includes('GEMINI_API_KEY')?'fixture-key':names.includes('CLOUDFLARE_API_TOKEN')?'cf-key':names.includes('CLOUDFLARE_ACCOUNT_ID')?'account':'',
  db:{rpc:()=>({data:17}),from:()=>{const q:any={select:()=>q,eq:()=>q,maybeSingle:()=>({data:null}),update:(value:any)=>{updates.push(value);return q;},then:(resolve:any)=>resolve({data:null})};return q;}}} as unknown as Runtime;
 return {rt,updates,routes};
}
const candidate={url:'https://publisher.example/news',title:'President starts 3-day official visit',lead:'Officials discuss trade.',body:'The president held talks.',
 published_at:'2026-12-02T12:00:00Z',language:'en',country:'TR',domain:'publisher.example',provider:'fixture',provider_id:'one'};

Deno.test('a correct written duration succeeds on its first semantic response without backup calls',async()=>{
 const old=globalThis.fetch,f=fixture();let calls=0;
 globalThis.fetch=async()=>{calls++;return Response.json({candidates:[{content:{parts:[{text:JSON.stringify({verdict:'substantive',evidence_index:0,
  title_ru:'Президент начал трёхдневный официальный визит',excerpt_ru:'Лукашенко обсудил торговое сотрудничество.'})}]}}]});};
 try{const result=await translateCard(f.rt,{id:1} as Job,null,candidate,{domain:'publisher.example',country:'TR',name:'Example'},'Officials discuss trade.',[{quote:'The president held talks.',context:'The president held talks.'}] as any);
  assert(result.accepted);equal(calls,1);equal(f.updates[0].details.accepted,true);
 }finally{globalThis.fetch=old;}
});

Deno.test('a missing quantity is recorded specifically, without logging article text or credentials',async()=>{
 const old=globalThis.fetch,f=fixture();let calls=0;
 globalThis.fetch=async()=>{calls++;const text=JSON.stringify({title_ru:'Президент начал официальный визит',excerpt_ru:'Обсудили торговлю.'});
  return calls===1?Response.json({candidates:[{content:{parts:[{text}]}}]}):Response.json({result:{response:text}});};
 try{let failed=false;try{await translateCard(f.rt,{id:1} as Job,null,candidate,{domain:'publisher.example',country:'TR',name:'Example'},'Officials discuss trade.');}catch{failed=true;}
  assert(failed);equal(f.updates[0].details.validation_errors,['missing_source_number:3']);
  assert(!JSON.stringify(f.updates).includes('fixture-key'));assert(!JSON.stringify(f.updates).includes(candidate.title));
 }finally{globalThis.fetch=old;}
});
