// A card may belong to several editorial sections; the stored global order
// cannot encode independent editorial priorities. Respect precisely the
// section's positive integer rank from the producer. Legacy/unranked data
// and section IV retain their original order; this does not mutate the bundle.
type Ranked={editorial_rank_by_section?:unknown};
export function bankSectionOrder<T extends Ranked>(cards:T[],section:number):T[]{
 if(![1,2,3].includes(section))return cards;
 const rank=(card:T):number|null=>{
  const ranks=card.editorial_rank_by_section;
  if(!ranks||typeof ranks!=="object"||Array.isArray(ranks)||!Object.prototype.hasOwnProperty.call(ranks,String(section)))return null;
  const r=(ranks as Record<string,unknown>)[String(section)];
  return typeof r==="number"&&Number.isSafeInteger(r)&&r>0?r:null;
 };
 const indexed=cards.map((card,index)=>({card,index,rank:rank(card)}));
 if(indexed.every(v=>v.rank===null))return cards;
 indexed.sort((a,b)=>(a.rank??Infinity)-(b.rank??Infinity)||a.index-b.index);
 return indexed.map(v=>v.card);
}
