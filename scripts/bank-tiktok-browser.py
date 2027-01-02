"""Offline browser acceptance for Bank-BB. Run from an isolated dependency-installed checkout:
BANK_TIKTOK_CHROMIUM=/usr/bin/chromium python scripts/bank-tiktok-browser.py
Requires Python Playwright. Only localhost is allowed; no production setup, data, network or keys.
"""
import contextlib, json, os, pathlib, shutil, subprocess, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright, expect
root=pathlib.Path.cwd()
assert (root/'src/BankDrafts.tsx').is_file()
browser_bin=os.getenv('BANK_TIKTOK_CHROMIUM') or shutil.which('chromium') or shutil.which('google-chrome')
assert browser_bin, 'set BANK_TIKTOK_CHROMIUM'
import socket
with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
with tempfile.TemporaryDirectory(prefix='bank-tiktok-browser-',dir=root) as tmp:
 fixture=pathlib.Path(tmp)
 (fixture/'index.html').write_text('<div id="root"></div><script type="module" src="./test.tsx"></script>')
 (fixture/'test.tsx').write_text('''
import React from "react";import{createRoot}from"react-dom/client";
import{BankDrafts}from"/src/BankDrafts";import{I18nProvider}from"/src/i18n";import{ReportProvider}from"/src/reportWorkspace";import{MonitorAccessProvider,useMonitorAccess}from"/src/access";
const grants=new URL(location.href).searchParams.has("grants");
if(grants){localStorage.setItem("monitor-workroom-network-config-v1",JSON.stringify({url:"https://kcmmnngcjfmyjzzczvko.supabase.co",anonKey:"fixture-key",roomKey:"fixture"}));localStorage.setItem("monitor-workroom-network-session-v1",JSON.stringify({userId:"00000000-0000-4000-8000-000000000002",accessToken:"fixture-token",refreshToken:"fixture-refresh",expiresAt:Date.now()+3600000,email:"fixture@example.invalid"}))}
function GrantProbe(){const a=useMonitorAccess();const [checking,setChecking]=React.useState(false);return <><button disabled={checking} onClick={()=>{setChecking(true);void a.refreshAccess().finally(()=>setChecking(false))}}>Права</button>{a.canOpenModule("bank_bb")&&<ReportProvider scope="grant-fixture"><BankDrafts administrator={a.profile.isAdmin} token={a.session.accessToken} query="" room={null}/></ReportProvider>}</>}
createRoot(document.getElementById("root")!).render(<I18nProvider>{grants?<MonitorAccessProvider><GrantProbe/></MonitorAccessProvider>:<ReportProvider scope="offline"><BankDrafts administrator={new URL(location.href).searchParams.get("role")==="admin"} token="offline.actor" query="" room={null}/></ReportProvider>}</I18nProvider>)
''')
 origin=f'http://127.0.0.1:{port}';base=origin+'/'+fixture.name+'/index.html'
 p=subprocess.Popen(['node_modules/.bin/vite','--host','127.0.0.1','--port',str(port),'--strictPort'],stdout=subprocess.DEVNULL,stderr=subprocess.STDOUT)
 try:
  for _ in range(100):
   try:urllib.request.urlopen(base,timeout=1).close();break
   except OSError:time.sleep(.15)
  with sync_playwright() as w:
   br=w.chromium.launch(executable_path=browser_bin,headless=True,args=['--no-sandbox'])
   page=br.new_page();page.set_default_timeout(12000)
   reads=[]; errors=[];extra=[];patch=[];rev=[1];mods={};bad=[False];grant=[False];global_enabled=[True];grant_requests=[];rank_mock=[False]
   meta={'run_id':'112','run_number':9,'generated_at':'2027-01-02T10:00:00Z','week_key':'2026-W53','lookback_hours':168,'item_count':1}
   prev={**meta,'run_id':'111','run_number':8,'item_count':0}
   card={'item_id':'222','bucket':'review','url':'https://www.tiktok.com/@test/video/222','title':'Банковская карточка','excerpt':'Контрольный лид','banks':['Банк'],'topic':'Карта','published_at':None}
   thr={'run_id':'601','collected':'2027-01-02T10:00:00Z'}
   oldthr={'run_id':'600','collected':'2026-12-26T10:00:00Z'}
   def msg(code,text,**kw):
    return {'code':code,'url':'https://www.threads.com/@fixture/post/'+code,'text':text,'published':None,'banks':['Банк'],'likes':None,'views':None,'replies':None,'reposts':None,'quotes':None,**kw}
   thread_items=[msg('POST1','Исходный текст',is_reply=False,queue='approved'),msg('REPLY','Ответ к посту',is_reply=True,queue='review',parent_url='https://www.threads.com/@fixture/post/POST1',root_url='https://www.threads.com/@example/post/ROOT1'),msg('LEG01','Старое сообщение'),msg('REPL2','Ответ без связи',is_reply=True,queue='approved',parent_url='https://invalid.example/post/POST1')]
   ranked_run={'run_id':'701','window_start':'2026-12-26T10:00:00Z','window_end':'2027-01-02T10:00:00Z'}
   legacy_run={'run_id':'700','window_start':'2026-12-19T10:00:00Z','window_end':'2026-12-26T10:00:00Z'}
   def rank_card(id,title,rank=None):
    out={'id':id,'title':title,'source':'Fixture','kind':'article','sections':[1,2,3,4],'text':'Синтетический материал','links':[{'label':'Fixture','url':'https://example.invalid/'+id}]}
    if rank is not None:out['editorial_rank_by_section']=rank
    return out
   rank_cards=[rank_card('legacy','Material D'),rank_card('c','Material C',{'1':2,'2':2,'3':3}),rank_card('b','Material B',{'1':3,'2':1,'3':1}),rank_card('a','Material A',{'1':1,'2':3,'3':2})]
   def mock(rt):
    q=rt.request;url=q.url
    if url.startswith(origin+'/') or url.startswith('data:'):return rt.continue_()
    if url=='https://kcmmnngcjfmyjzzczvko.supabase.co/rest/v1/rpc/monitor_access_snapshot':
     headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'POST,OPTIONS'}
     if q.method=='OPTIONS':return rt.fulfill(status=204,headers=headers)
     assert q.headers.get('authorization')=='Bearer fixture-token'
     grant_requests.append('snapshot')
     return rt.fulfill(status=200,json={'profile':{'id':'00000000-0000-4000-8000-000000000002','display_name':'Fixture','email':'fixture@example.invalid','is_admin':False,'name_confirmed':True,'status':'active','locale':'ru'},'globals':[{'monitor_key':'bank_bb','enabled':global_enabled[0]}],'personal':[{'monitor_key':'bank_bb','enabled':grant[0]}]},headers=headers)
    if not url.startswith('https://caskauzffgfjxiwiexhf.supabase.co/functions/v1/bank-'):
     extra.append(url.split('?')[0]);return rt.abort()
    path=url.split('/functions/v1/')[1];status=200
    if q.method=='OPTIONS':return rt.fulfill(status=204,headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET,PATCH,OPTIONS'})
    reads.append((q.method,path))
    if path.startswith('bank-drafts'):
     if rank_mock[0]:
      is_legacy=path.endswith('run=700');rr=legacy_run if is_legacy else ranked_run
      items=[{k:v for k,v in c.items() if k!='editorial_rank_by_section'} for c in rank_cards] if is_legacy else rank_cards
      body={'runs':[ranked_run,legacy_run],'states':[],'draft':{'schema':'bank.draft.v1','mode':'automatic','run_id':rr['run_id'],'start':rr['window_start'],'end':rr['window_end'],'items':items}}
     else:body={'runs':[],'states':[],'draft':None}
    elif path.startswith('bank-threads'):
     body={'runs':[thr,oldthr],'bundle':{**(oldthr if path.endswith('run=600') else thr),'items':[msg('LEG00','Неизвестный тип прошлого выпуска')] if path.endswith('run=600') else thread_items}}
    elif path=='bank-tiktok':body={'runs':[{**meta,'revision':rev[0]},{**prev,'revision':1}]}
    elif path=='bank-tiktok?run=111':body={'bundle':{**prev,'revision':1,'items':[],'decisions':{}}}
    elif path=='bank-tiktok?run=112' and q.method=='PATCH':
     b=q.post_data_json;patch.append(b)
     if bad[0] or b['revision']!=rev[0]:
      bad[0]=False;mods['222']='comparison';rev[0]+=1;body={};status=409
     else:mods[b['item_id']]=b['bucket'];rev[0]+=1;body={'revision':rev[0]}
    elif path=='bank-tiktok?run=112':body={'bundle':{**meta,'revision':rev[0],'items':[card],'decisions':mods}}
    else:raise AssertionError(path)
    rt.fulfill(status=status,json=body,headers={'Access-Control-Allow-Origin':origin})
   page.route('**/*',mock);page.on('pageerror',lambda e:errors.append(str(e)));page.goto(base)
   tk=page.get_by_role('region',name='TikTok');expect(tk.get_by_text('Очередь проверки · 1')).to_be_visible()
   expect(page.get_by_role('button',name='Threads',exact=True)).to_be_visible()
   assert page.locator(".sidebar .nav-item").filter(has_text="Данные").count()==0
   threads=page.get_by_role('region',name='Threads')
   expect(threads.get_by_role('heading',name='Исходные посты · 1')).to_be_visible()
   expect(threads.get_by_role('heading',name='Комментарии к постам · 2')).to_be_visible()
   expect(threads.get_by_role('heading',name='Не определено · 1')).to_be_visible()
   assert threads.get_by_role('button',name='Сообщение, на которое дан ответ').count()==1
   assert threads.get_by_role('button',name='Начало ветки').count()==1
   page.get_by_role('button',name='Threads',exact=True).click()
   expect(threads.get_by_role('combobox',name='Threads',exact=True)).to_be_visible()
   expect(threads.get_by_text('Ответ к посту',exact=True)).to_be_visible()
   start_reads=len(reads)
   threads.get_by_role('combobox',name='Тип сообщения Threads').select_option('reply')
   expect(threads.get_by_text('Исходный текст',exact=True)).to_have_count(0)
   expect(threads.get_by_text('Ответ к посту',exact=True)).to_be_visible()
   threads.get_by_role('combobox',name='Статус Threads').select_option('review')
   expect(threads.get_by_role('heading',name='Комментарии к постам · 1')).to_be_visible()
   expect(threads.get_by_text('Ответ без связи',exact=True)).to_have_count(0)
   assert len(reads)==start_reads,reads[start_reads:]
   threads.get_by_role('combobox',name='Тип сообщения Threads').select_option('all')
   threads.get_by_role('combobox',name='Статус Threads').select_option('all')
   threads.get_by_role('combobox',name='Threads',exact=True).select_option('600')
   expect(threads.get_by_role('heading',name='Не определено · 1')).to_be_visible()
   expect(threads.get_by_text('Неизвестный тип прошлого выпуска',exact=True)).to_be_visible()
   print('PASS Threads browser: main/reply/unknown grouping in All sections, independent tab, review filter with zero new reads, historical unknown and validated relations.')
   page.get_by_role('button',name='TikTok',exact=True).click();expect(tk.get_by_role('combobox',name='TikTok')).to_be_visible()
   base_reads=len(reads);page.get_by_role('button',name='Обновить',exact=True).click()
   expect(tk.get_by_text('Очередь проверки · 1')).to_be_visible()
   assert reads[base_reads:]==[('GET','bank-tiktok')],reads[base_reads:]
   tk.get_by_label('Раздел').select_option('accepted');expect(tk.get_by_text('Первичные отзывы и комментарии граждан · 1')).to_be_visible()
   tk.get_by_role('button',name='Удалить',exact=True).click();expect(tk.get_by_text('Показать удалённые (1)')).to_be_visible()
   tk.get_by_text('Показать удалённые (1)').click();expect(tk.get_by_text('Удалённые · 1')).to_be_visible();tk.get_by_label('Раздел').select_option('review')
   expect(tk.get_by_text('Очередь проверки · 1')).to_be_visible();bad[0]=True;tk.get_by_label('Раздел').select_option('accepted')
   expect(tk.get_by_text('Сравнения банков · 1')).to_be_visible();expect(tk.get_by_role('status')).to_contain_text('Другой оператор')
   tk.get_by_role('combobox',name='TikTok').select_option('111');expect(tk.get_by_text('Очередь проверки · 0')).to_be_visible()
   assert not errors,(errors,extra);assert not extra,extra
   assert [b['revision'] for b in patch]==[1,2,3,4],patch
   print('PASS Chromium: all sections, standalone, 0 hidden pulls, no-change refresh, move, remove, restore, conflict reload, historical empty run. Network: only local mocks.')
   page.goto(base+'?role=admin');expect(page.locator('.sidebar .nav-item').filter(has_text='Данные')).to_be_visible();expect(page.get_by_role('region',name='TikTok').get_by_text('Сравнения банков · 1')).to_be_visible()
   before=len(reads);page.goto(base+'?grants');expect(page.get_by_role('button',name='Права')).to_be_visible();assert len(reads)==before
   assert page.get_by_role('region',name='TikTok').count()==0
   grant[0]=True;page.get_by_role('button',name='Права').click();expect(page.get_by_role('button',name='Права')).to_be_enabled();expect(page.get_by_role('region',name='TikTok')).to_be_visible();assert page.locator('.sidebar .nav-item').filter(has_text='Данные').count()==0
   grant[0]=False;page.get_by_role('button',name='Права').click();expect(page.get_by_role('button',name='Права')).to_be_enabled();expect(page.get_by_role('region',name='TikTok')).to_have_count(0)
   grant[0]=True;global_enabled[0]=False;page.get_by_role('button',name='Права').click();expect(page.get_by_role('button',name='Права')).to_be_enabled();expect(page.get_by_role('region',name='TikTok')).to_have_count(0)
   global_enabled[0]=True;page.get_by_role('button',name='Права').click();expect(page.get_by_role('button',name='Права')).to_be_enabled();expect(page.get_by_role('region',name='TikTok')).to_be_visible()
   assert len(grant_requests)>=5,grant_requests
   assert not errors,(errors,extra);assert not extra,extra
   print('PASS bank grants browser: real AccessProvider on synthetic account, grant, revoke, maintenance, admin-only nav.')
   rank_mock[0]=True
   page.goto(base+'?ranked')
   heading=['1. Национальный банк Беларуси','2. Беларусбанк и другие банки','3. Экспертные оценки и экономика Беларуси','4. Международные рынки и банки']
   orders=[['Material A','Material C','Material B','Material D'],['Material B','Material C','Material A','Material D'],['Material B','Material A','Material C','Material D'],['Material D','Material C','Material B','Material A']]
   def check_rank(idx,expected):
    section=page.locator('section.panel.bank-block').filter(has=page.get_by_role('heading',name=heading[idx],exact=True))
    expect(section.locator('.publication-title')).to_have_text(expected)
   for idx,seq in enumerate(orders):check_rank(idx,seq)
   page.get_by_role('button',name='Беларусбанк и другие банки',exact=True).click()
   check_rank(1,orders[1])
   page.locator('.sidebar .nav-item').filter(has_text='Архив').click()
   check_rank(1,orders[1])
   page.locator('select.bank-select').first.select_option('700')
   for idx in range(4):check_rank(idx,orders[3])
   assert not errors,(errors,extra);assert not extra,extra
   print('PASS bank editorial ordering: All sections, selected section, archive, legacy and IV unchanged.')
   br.close()
 finally:
  p.terminate()
  with contextlib.suppress(subprocess.TimeoutExpired):p.wait(5)
