export const threadTypes=["post","reply","unknown"] as const;
export type ThreadType=typeof threadTypes[number];
export type ThreadQueue="approved"|"review"|"unknown";
type Meta={is_reply?:unknown;queue?:unknown};
export function threadType(p:Meta):ThreadType{return p.is_reply===false?"post":p.is_reply===true?"reply":"unknown"}
export function threadQueue(p:Meta):ThreadQueue{return p.queue==="approved"||p.queue==="review"?p.queue:"unknown"}
export function threadLink(v:unknown,ownCode:string):string|null{
 if(typeof v!=="string")return null;
 const m=/^https:\/\/www\.threads\.com\/@[A-Za-z0-9._]+\/post\/([A-Za-z0-9_-]{5,40})$/.exec(v)
 return m&&m[1]!==ownCode?v:null
}
export function filterThreads<T extends Meta & {text:string;url:string;banks:string[]}>(items:T[],query:string,queue:ThreadQueue|"all"):T[]{
 const needle=query.trim().toLowerCase();
 return items.filter(p=>(queue==="all"||threadQueue(p)===queue)&&[p.text,p.url,...p.banks].join(" ").toLowerCase().includes(needle))
}
