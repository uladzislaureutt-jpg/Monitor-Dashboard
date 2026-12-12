import {useEffect, useState} from "react";
import {desktopApi} from "../api";
import {useI18n} from "../i18n";
import type {WorldSourceStats} from "../types";
import catalog from "../worldSources.json";

export function WorldSourceCatalog() {
  const {locale} = useI18n();
  const be = locale === "be";
  const [rows, setRows] = useState<WorldSourceStats[] | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const update = (event: Event) => {
      if (!(event instanceof CustomEvent) || event.detail?.monitorKey === "world_trends") setRevision(n => n+1);
    };
    window.addEventListener("monitor:data-updated", update);
    window.addEventListener("monitor:moderation-changed", update);
    return () => {window.removeEventListener("monitor:data-updated", update);window.removeEventListener("monitor:moderation-changed", update);};
  }, []);
  useEffect(() => {
    let cancelled=false;
    setError("");
    desktopApi.worldTrends(1).then(data => {if(!cancelled) setRows(data.sources);})
      .catch(reason => {if(!cancelled) setError(String(reason));});
    return () => {cancelled=true;};
  }, [revision]);
  const sources = rows?.length ? rows : catalog.map((source,index)=>({id:-index-1,name:source.name,domain:source.domain,day:0,week:0,month:0,year:0,allTime:0}));
  if(error) return <section className="panel world-catalog-panel"><p role="alert" className="notice error">{error}</p></section>;
  if(rows===null) return <section className="panel world-catalog-panel"><p className="muted">Загрузка…</p></section>;
  return (
    <section className="panel world-catalog-panel" aria-label={be ? "Крыніцы" : "Источники"}>
      <div className="panel-head"><div><h3>{be ? "Крыніцы" : "Источники"}</h3><p>{be ? "Знойдзена — ахоп пошуку за 24 гадзіны. Адабрана — унікальныя ўдзельнікі трэндаў; пры невядомай даце выкарыстоўваецца першае выяўленне. Архіў бестэрміновы." : "Найдено — охват поиска за 24 часа. Отобрано — уникальные участники трендов; при неизвестной дате используется первое обнаружение. Архив бессрочный."}</p></div></div>
      <div className="table-wrap"><table className="sources-table world-source-table"><thead><tr><th>{be ? "Рэдакцыя" : "Редакция"}</th><th>{be ? "Знойдзена · 24 г" : "Найдено · 24 ч"}</th><th>{be ? "Адабрана · 24 г" : "Отобрано · 24 ч"}</th><th>7 {be ? "дзён" : "дней"}</th><th>30 {be ? "дзён" : "дней"}</th><th>365 {be ? "дзён" : "дней"}</th><th>{be ? "Увесь час" : "Всё время"}</th></tr></thead><tbody>{sources.map(source => <tr key={source.id}><td><b>{source.name}</b><small>{source.domain}</small></td><td>{'foundDay' in source ? source.foundDay ?? 0 : 0}</td><td>{source.day}</td><td>{source.week}</td><td>{source.month}</td><td>{source.year}</td><td>{source.allTime}</td></tr>)}</tbody></table></div>
    </section>
  );
}

