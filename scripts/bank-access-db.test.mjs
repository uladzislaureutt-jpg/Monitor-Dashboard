import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
const require=createRequire(import.meta.url)
const {PGlite}=await import(resolve(process.env.PGLITE_PATH||'node_modules/@electric-sql/pglite','dist/index.js'))
const moduleSql=await readFile(new URL('../backend/supabase/bank_access.sql',import.meta.url),'utf8')
const fixture=`
 create role anon; create role authenticated; create role service_role;
 create schema auth;
 create function auth.uid() returns uuid language sql stable as 'select nullif(current_setting(''request.jwt.claim.sub'',true),'''')::uuid';
 grant usage on schema auth to authenticated,anon;
 create table public.monitor_profiles(id uuid primary key,status text not null,is_admin boolean not null,password_change_required boolean not null);
 create table public.monitor_access(monitor_key text primary key,enabled boolean,maintenance_message_ru text,maintenance_message_be text);
 create table public.user_monitor_access(user_id uuid references public.monitor_profiles,monitor_key text references public.monitor_access,enabled boolean default false,primary key(user_id,monitor_key));
 alter table monitor_profiles enable row level security;
 alter table monitor_access enable row level security;
 alter table user_monitor_access enable row level security;
 grant select on monitor_profiles, monitor_access, user_monitor_access to authenticated;
 create policy profiles_self on monitor_profiles for select to authenticated using(id=auth.uid());
 create policy own_grants on user_monitor_access for select to authenticated using(user_id=auth.uid());
 create policy global_access on monitor_access for select to authenticated using(exists(select 1 from monitor_profiles p where p.id=auth.uid() and status='active'));
`;
const ids={admin:'00000000-0000-4000-8000-000000000001',operator:'00000000-0000-4000-8000-000000000002',other:'00000000-0000-4000-8000-000000000003',suspended:'00000000-0000-4000-8000-000000000004',password:'00000000-0000-4000-8000-000000000005'};
test('actual SQL policy: default deny, explicit grant, same existing role controls, revocation and no privilege enlargement',async()=>{
 const db=new PGlite();await db.exec(fixture);
 try{
  await db.query("insert into monitor_profiles values($1,'active',true,false),($2,'active',false,false),($3,'active',false,false),($4,'suspended',false,false),($5,'active',false,true)",Object.values(ids));
  await db.exec("insert into monitor_access values('world_trends',true,'','');");
  await db.query("insert into user_monitor_access(user_id,monitor_key,enabled) values($1,'world_trends',true)",[ids.other]);
  await db.exec(moduleSql);await db.exec(moduleSql);
  const val=async(sql,args=[]) => (await db.query(sql,args)).rows[0].v;
  const auth=async(id)=>{
   await db.exec('reset role; set role authenticated;');
   await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id]);
   return val('select monitor_bank_content_access() as v')
  }
  const grant=async(id,bool=true)=>{await db.exec('reset role');await db.query("insert into user_monitor_access values($1,'bank_bb',$2) on conflict(user_id,monitor_key) do update set enabled=excluded.enabled",[id,bool])};
  assert.equal(await val("select count(*)::int v from user_monitor_access where monitor_key='bank_bb'"),0);
  assert.equal(await val("select count(*)::int v from user_monitor_access where monitor_key='world_trends'"),1);
  assert.equal(await val("select has_function_privilege('anon','monitor_bank_content_access()','EXECUTE') v"),false);
  assert.deepEqual(await auth(ids.admin),{uid:ids.admin,role:'admin'});
  assert.equal(await auth(ids.operator),null);assert.equal(await auth(ids.other),null);
  await grant(ids.operator);assert.deepEqual(await auth(ids.operator),{uid:ids.operator,role:'operator'});
  await assert.rejects(db.query("insert into user_monitor_access values($1,'bank_bb',true)",[ids.other]));
  await grant(ids.operator,false);assert.equal(await auth(ids.operator),null);await grant(ids.operator);
  await grant(ids.suspended);assert.equal(await auth(ids.suspended),null);
  await grant(ids.password);assert.equal(await auth(ids.password),null);
  await db.exec("reset role; update monitor_access set enabled=false where monitor_key='bank_bb'");
  assert.equal(await auth(ids.operator),null);assert.deepEqual(await auth(ids.admin),{uid:ids.admin,role:'admin'});
  await db.exec("reset role; update monitor_access set enabled=true where monitor_key='bank_bb'");assert.deepEqual(await auth(ids.operator),{uid:ids.operator,role:'operator'});
 }finally{await db.close()}
})
