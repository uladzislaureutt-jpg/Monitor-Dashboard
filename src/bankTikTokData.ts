export const bankTikTokURL="https://caskauzffgfjxiwiexhf.supabase.co/functions/v1/bank-tiktok";
export const buckets=["accepted","comparison","review"] as const;
export type Bucket=typeof buckets[number] | "hidden";
export type Run={run_id:string;run_number:number;generated_at:string;week_key:string;lookback_hours:number;item_count:number;revision:number};
export type Item={item_id:string;bucket:Exclude<Bucket,"hidden">;url:string;title:string;excerpt:string;banks:string[];topic:string;published_at:string|null};
export type Bundle=Run & {items:Item[];decisions:Record<string,Bucket>};
export type Cache={bundles:Map<string,Bundle>};
export const newCache=():Cache=>({bundles:new Map()});
export function remember(c:Cache,b:Bundle){c.bundles.delete(b.run_id);c.bundles.set(b.run_id,b);if(c.bundles.size>3)c.bundles.delete(c.bundles.keys().next().value!)}
export type Call=(path:string,patch?:object)=>Promise<any>;
export async function loadTikTok(call:Call,c:Cache,id:string) {
 const {runs}=await call("");
 if(!Array.isArray(runs)||runs.length>100||runs.some(r=>!r||typeof r.run_id!=="string"||!Number.isSafeInteger(r.revision)||r.revision<1))throw Error("runs");
 const active:Run|undefined=id?runs.find(r=>r.run_id===id):runs[0];
 if(!active){if(id)throw Error("missing");return {runs:runs as Run[],bundle:null}}
 const hit=c.bundles.get(active.run_id);
 if(hit&&hit.revision===active.revision)return {runs:runs as Run[],bundle:hit};
 const {bundle:b}=await call("?run="+encodeURIComponent(active.run_id));
 if(!b||b.run_id!==active.run_id||!Number.isSafeInteger(b.revision)||b.revision<active.revision||!Array.isArray(b.items)||b.items.length!==b.item_count||!b.decisions)throw Error("bundle");
 return {runs:runs as Run[],bundle:b as Bundle};
}
export function displayBucket(b:Bundle,i:Item):Bucket{return b.decisions[i.item_id]||i.bucket}
export function socialPart(part:number){return part===5||part===6}
