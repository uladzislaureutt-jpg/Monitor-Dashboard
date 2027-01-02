export const bankSocialURL="https://caskauzffgfjxiwiexhf.supabase.co/functions/v1/bank-social-control";
export const socialDepths=[24,48,72,96,168];
export type SocialModule="threads"|"tiktok";
export type SocialState={ready:boolean;status:string;id?:string;time?:string;seconds?:number};
export function isActiveSocial(s?:SocialState){return ["queued","in_progress","requested","waiting","pending"].includes(s?.status||"")}
export function isBlockedSocial(s?:SocialState){return isActiveSocial(s)||s?.status==="dispatch_unknown"}
