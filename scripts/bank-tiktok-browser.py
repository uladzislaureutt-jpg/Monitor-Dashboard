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
import{BankDrafts}from"/src/BankDrafts";import{I18nProvider}from"/src/i18n";import{ReportProvider}from"/src/reportWorkspace";
createRoot(document.getElementById("root")!).render(<I18nProvider><ReportProvider scope="offline"><BankDrafts administrator={new URL(location.href).searchParams.get("role")==="admin"} token="offline.actor" query="" room={null}/></ReportProvider></I18nProvider>)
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
   reads=[]; errors=[];extra=[];patch=[];rev=[1];mods={};bad=[False]
   meta={'run_id':'112','run_number':9,'generated_at':'2027-01-02T10:00:00Z','week_key':'2026-W53','lookback_hours':168,'item_count':1}
   prev={**meta,'run_id':'111','run_number':8,'item_count':0}
   card={'item_id':'222','bucket':'review','url':'https://www.tiktok.com/@test/video/222','title':'Банковская карточка','excerpt':'Контрольный лид','banks':['Банк'],'topic':'Карта','published_at':None}
   def mock(rt):
    q=rt.request;url=q.url
    if url.startswith(origin+'/') or url.startswith('data:'):return rt.continue_()
    if not url.startswith('https://caskauzffgfjxiwiexhf.supabase.co/functions/v1/bank-'):
     extra.append(url.split('?')[0]);return rt.abort()
    path=url.split('/functions/v1/')[1];status=200
    if q.method=='OPTIONS':return rt.fulfill(status=204,headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET,PATCH,OPTIONS'})
    reads.append((q.method,path))
    if path.startswith('bank-drafts'):body={'runs':[],'states':[],'draft':None}
    elif path.startswith('bank-threads'):body={'runs':[],'bundle':None}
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
   assert page.get_by_role("button",name="Данные",exact=True).count()==0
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
   page.goto(base+'?role=admin');expect(page.get_by_role('button',name='Данные',exact=True)).to_be_visible()
   br.close()
 finally:
  p.terminate()
  with contextlib.suppress(subprocess.TimeoutExpired):p.wait(5)
