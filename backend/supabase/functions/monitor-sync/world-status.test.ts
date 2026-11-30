import {strToU8,zipSync} from 'npm:fflate@0.8.2';
import {assertEquals,assertThrows} from 'jsr:@std/assert@1';
import {statusFromReportZip,sanitizeWorldStatus} from './world-status.ts';

const sample={version:1,monitor_key:'world_trends',checked_at:'2026-11-30T08:45:00Z',rows:[{key:'cf',label:'Cloudflare',unit:'neurons',day_used:0,day_limit:6000,day_remaining:6000,month_used:3335,month_limit:null,month_remaining:null,account_remaining:null,reset_timezone:'UTC'}],last_analysis:{at:'2026-11-30T06:17:00Z',status:'partial_semantics',trends:9},private_key:'must not leave the server'};
Deno.test('runtime status is extracted independently from publication packages without exposing extra fields',()=>{
 const zip=zipSync({'report.json':strToU8(JSON.stringify({budget_status:sample,trends:[{secret:'not returned'}]})),'report.html':strToU8('<html>not read</html>')});
 const result=statusFromReportZip(zip)!;assertEquals(result.rows[0].month_remaining,null);assertEquals(result.rows[0].account_remaining,null);
 assertEquals(result.last_analysis?.status,'partial_semantics');assertEquals('private_key' in result,false);assertEquals('trends' in result,false);
});
Deno.test('old reports without quota status return no data rather than a fake zero',()=>assertEquals(statusFromReportZip(zipSync({'report.json':strToU8('{}')})),null));
Deno.test('invalid status versions and nonfinite usage are handled safely',()=>{
 assertThrows(()=>sanitizeWorldStatus({...sample,version:2}));
 assertEquals(sanitizeWorldStatus({...sample,rows:[{...sample.rows[0],day_remaining:Infinity}]})!.rows[0].day_remaining,null);
});
