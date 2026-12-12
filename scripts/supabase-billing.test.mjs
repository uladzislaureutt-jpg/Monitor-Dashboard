import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDays, parseMb, summarizeDays, validDate } from "../src/supabaseBilling.ts";
test("accept decimal comma, reject negative, blank and invalid dates",()=>{
  assert.equal(parseMb("12,5"),12.5);
  assert.equal(parseMb("0"),0);
  for(const x of ["","-1","Infinity","1e3","a","1,2,3"]) assert.equal(parseMb(x),null);
  assert.equal(validDate("2026-02-30"),false);
  assert.equal(validDate("2026-12-11"),true);
});
test("correct a previous date, reject invalid data and future or partial current day",()=>{
  const rows=normalizeDays([
    {date:"2026-12-09",egressMb:20,logsMb:10},
    {date:"2026-12-09",egressMb:40,logsMb:20},
    {date:"2026-12-10",egressMb:-1,logsMb:0},
    {date:"2026-12-12",egressMb:1000,logsMb:1000}
  ]);
  const r=summarizeDays(rows,"2026-12-12");
  assert.deepEqual(r.last,{date:"2026-12-09",egressMb:40,logsMb:20});
  assert.equal(r.forecast,null);
  assert.equal(r.stale,true);
});
test("project recent complete days across cycle reset without treating missing days as zero",()=>{
  const r=summarizeDays([
    {date:"2026-12-10",egressMb:90,logsMb:15},
    {date:"2026-12-16",egressMb:80,logsMb:16},
    {date:"2026-12-17",egressMb:70,logsMb:14},
    {date:"2026-12-19",egressMb:100,logsMb:20}
  ],"2026-12-20");
  assert.equal(r.recentCount,3);
  assert.equal(r.last.date,"2026-12-19");
  assert.equal(r.stale,false);
  assert.equal(r.forecast.egressGb,2.5);
  assert.equal(r.forecast.logsGb,0.5);
});
