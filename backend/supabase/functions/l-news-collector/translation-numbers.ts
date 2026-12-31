/** Compare quantities, including normal Russian inflection and compounds. */
const forms:Record<number,string>={
 0:'ноль нуля',1:'один одна одно одну одного одной одному одним',2:'два две двух двум двумя',
 3:'три трех трёх трем трём тремя',4:'четыре четырех четырёх четырем четырём четырьмя',
 5:'пять пяти пятью',6:'шесть шести шестью',7:'семь семи семью',8:'восемь восьми восемью',9:'девять девяти девятью',
 10:'десять десяти десятью',11:'одиннадцать одиннадцати',12:'двенадцать двенадцати',13:'тринадцать тринадцати',
 14:'четырнадцать четырнадцати',15:'пятнадцать пятнадцати',16:'шестнадцать шестнадцати',17:'семнадцать семнадцати',
 18:'восемнадцать восемнадцати',19:'девятнадцать девятнадцати',20:'двадцать двадцати',30:'тридцать тридцати',
 40:'сорок сорока',50:'пятьдесят пятидесяти',60:'шестьдесят шестидесяти',70:'семьдесят семидесяти',
 80:'восемьдесят восьмидесяти',90:'девяносто девяноста',100:'сто ста',200:'двести двухсот',
 300:'триста трехсот трёхсот',400:'четыреста четырехсот четырёхсот',500:'пятьсот пятисот',
 600:'шестьсот шестисот',700:'семьсот семисот',800:'восемьсот восьмисот',900:'девятьсот девятисот'};
const words=new Map(Object.entries(forms).flatMap(([n,s])=>s.split(' ').map(w=>[w,Number(n)] as const)));
const scales:[RegExp,bigint][]=[[/^(?:billion|bn\b|млрд|миллиард)/i,1000000000n],
 [/^(?:million|млн|миллион)/i,1000000n],[/^(?:thousand|mil\b|тыс|тысяч)/i,1000n]];

function decimalKey(value:string,factor=1n){
 const [whole,part='']=value.split('.');
 let raw=(BigInt(whole+part)*factor).toString().padStart(part.length+1,'0');
 if(part.length)raw=raw.slice(0,-part.length)+'.'+raw.slice(-part.length);
 return raw.includes('.')?raw.replace(/0+$/,'').replace(/\.$/,''):raw;
}
// Polish abbreviations and inflected scale nouns; only in Polish source text.
const polishScales:[RegExp,bigint][]=[
 [/^(?:mld|miliard(?:a|y|ów|om|ami|ach)?)(?![\p{L}\p{N}])/iu,1000000000n],
 [/^(?:mln|milion(?:a|y|ów|om|ami|ach)?)(?![\p{L}\p{N}])/iu,1000000n],
 [/^(?:tys|tysiąc(?:a|e|om|ami|ach)?|tysięcy)(?![\p{L}\p{N}])/iu,1000n]
];
const ukrainianScales:[RegExp,bigint][]=[
 [/^(?:млрд|мільярд(?:а|и|ів|у|ом|ами|ах)?)(?![\p{L}\p{N}])/iu,1000000000n],
 [/^(?:млн|мільйон(?:а|и|ів|у|ом|ами|ах)?)(?![\p{L}\p{N}])/iu,1000000n],
 [/^(?:тис|тисяч(?:а|і|у|е|ею|ам|ами|ах)?)(?![\p{L}\p{N}])/iu,1000n]
];
function factorAt(text:string,polish=false,ukrainian=false){
 const suffix=text.trimStart();
 return (polish?polishScales.find(([p])=>p.test(suffix))?.[1]:undefined)
  ??(ukrainian?ukrainianScales.find(([p])=>p.test(suffix))?.[1]:undefined)
  ??scales.find(([p])=>p.test(suffix))?.[1]??1n;
}

function compoundNumber(prefix:string):number|null{
 let value=0,previous=10000,rest=prefix;
 const parts=[...words].concat([['одно',1]]).sort((a,b)=>b[0].length-a[0].length);
 while(rest){
  const part=parts.find(([w,n])=>rest.startsWith(w)&&n<previous);
  if(!part)return null;
  value+=part[1];previous=part[1];rest=rest.slice(part[0].length);
 }
 return value;
}

export function numberValues(text:string,source=false,language=''):Set<string>{
 const polish=source&&/^(?:pl|pol|polish)(?:[-_]|$)/i.test(language.trim());
 const ukrainian=source&&/^(?:uk|ukr|ukrainian)(?:[-_]|$)/i.test(language.trim());
 const dotGrouping=source&&/^(?:es|spa|spanish|pt|por|portuguese|de|deu|ger|german|it|ita|italian|eu|eus|baq|basque|ca|cat|catalan|vi|vie|vietnamese|id|ind|indonesian|nl|nld|dut|dutch|da|dan|danish)(?:[-_]|$)/i.test(language.trim());
 const values=new Set<string>();
 const consumed:[number,number][]=[];
 const tokens=[...text.toLowerCase().matchAll(/\d+(?:[.,]\d+)*|[а-яёіїєґў]+/g)];
 for(let i=0;i<tokens.length;i++){
  const word=tokens[i][0];
  const literalInteger=/^\d+$/.test(word)&&BigInt(word)<=1000000000000n;
  let value=literalInteger?Number(word):words.get(word);
  if(value===undefined){
   if(/^тысяч(?:а|и|у|е)$/.test(word)&&(i===0||!/^\d/.test(tokens[i-1][0])))values.add('1000');
   const compound=word.match(/^([а-яё]+?)(?:дневн|недельн|месячн|летн|годичн|часов|минутн|секундн|процентн|километров)[а-яё]*$/);
   if(compound){const n=compoundNumber(compound[1]);if(n!==null)values.add(String(n));}
   continue;
  }
  let previous=value,total=0n,j=i+1;
  while(j<tokens.length&&!text.slice(tokens[j-1].index!+tokens[j-1][0].length,tokens[j].index).trim()){
   const next=tokens[j][0],factor=factorAt(next,polish,ukrainian);
   if(factor!==1n){total+=BigInt(value)*factor;value=0;previous=1000000000000;j++;}
   else {
    const n=/^\d+$/.test(next)&&BigInt(next)<=1000000000000n?Number(next):words.get(next);
    if(n!==undefined&&n<previous&&previous>=20){previous=n;value+=n;j++;}else break;
   }
  }
  if(!literalInteger||j>i+1){
   values.add((total+BigInt(value)).toString());
   consumed.push([tokens[i].index!,tokens[j-1].index!+tokens[j-1][0].length]);
  }
  i=j-1;
 }
 for(const m of text.matchAll(/\d+(?:[ \u00a0\u202f]\d{3}(?!\d))*(?:[.,]\d+)*/g)){
  if(consumed.some(([a,b])=>m.index!>=a&&m.index!+m[0].length<=b))continue;
  const raw=m[0].replace(/[ \u00a0\u202f]/g,''),factor=factorAt(text.slice(m.index!+m[0].length),polish,ukrainian);
  if(dotGrouping&&/^[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/.test(raw)){
   values.add(decimalKey(raw.replaceAll('.','').replace(',','.'),factor));
  }else if((dotGrouping||polish||ukrainian)&&/^\d+,\d+$/.test(raw)){
   values.add(decimalKey(raw.replace(',','.'),factor));
  }else if(/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(raw)){
   values.add(decimalKey(raw.replaceAll(',',''),factor));
   if(!source&&raw.indexOf(',')===raw.lastIndexOf(',')&&!raw.includes('.'))values.add(decimalKey(raw.replace(',','.'),factor));
  }else if(/^\d+(?:[.,]\d+)?$/.test(raw))values.add(decimalKey(raw.replace(',','.'),factor));
  else for(const part of raw.split(/[.,]/))values.add(decimalKey(part));
 }
 return values;
}

export function missingSourceNumbers(original:string,translated:string,language=''){
 // Normalize only the explicit war designation, not arbitrary ordinal numbers.
 const normalizedOriginal=original.replace(/\bWW\s*3\b|\bWorld\s+War\s+III\b/gi,'World War 3');
 const normalizedTarget=translated.replace(/(?<![\p{L}\p{N}])треть(?:я|ей|ю|ею)\s+миров(?:ая|ой|ую|ою)\s+войн(?:а|ы|е|у|ой|ою)(?![\p{L}\p{N}])/giu,'3 мировая война');
 const target=numberValues(normalizedTarget);
 return [...numberValues(normalizedOriginal,true,language)].filter(n=>!target.has(n));
}
