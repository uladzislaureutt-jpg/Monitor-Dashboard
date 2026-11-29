import { useEffect, useState } from "react";
import { desktopApi } from "../api";
import type { DashboardOverview, PublicationSummary, WorldSourceStats, WorldTrendsOverview } from "../types";
import { useI18n } from "../i18n";
import { PublicationCard } from "../components/PublicationCard";
import { VisualStories } from "../components/VisualStories";
import catalog from "../worldSources.json";

function SourceHeadlines({ source, revision }: { source: WorldSourceStats; revision: string | null }) {
  const { locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<PublicationSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [offset, setOffset] = useState(0);
  useEffect(() => { setItems([]); setOffset(0); }, [revision, source.name]);
  useEffect(() => {
    if (!open || items.length > offset) return;
    let cancelled = false;
    setLoading(true); setError("");
    desktopApi.archive({ monitorKey: "world_trends", source: source.name, periodDays: 1, limit: 50, offset })
      .then(page => { if (!cancelled) { setItems(old => offset ? [...old, ...page.items] : page.items); setTotal(page.total); } })
      .catch(reason => { if (!cancelled) setError(String(reason)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, offset, revision, source.name]);
  return <details className="world-source-headlines" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span className="world-source-arrow" aria-hidden="true">›</span><b>{source.name}</b><strong>{source.day}</strong></summary>
    {open && <div className="world-source-articles">
      {items.map(item => <button key={item.documentUid} className="world-headline" onClick={() => void desktopApi.openUrl(item.url)}>{item.title}</button>)}
      {error && <p role="alert" className="notice error">{error}</p>}
      {loading && <p className="muted">{locale === "be" ? "Загрузка…" : "Загрузка…"}</p>}
      {!loading && !error && !items.length && <p className="muted">{locale === "be" ? "За апошнія суткі публікацый няма." : "За последние сутки публикаций нет."}</p>}
      {!loading && items.length < total && <button className="secondary-button small-button" onClick={() => setOffset(items.length)}>{locale === "be" ? "Яшчэ 50" : "Ещё 50"}</button>}
    </div>}
  </details>;
}

export function WorldTrendsView({ data, loading, onOpenArchive, onSync, syncBusy }: {
  data: DashboardOverview | null; loading: boolean; onOpenArchive: () => void;
  onSync: () => void; syncBusy: boolean;
}) {
  const { locale, formatLocale } = useI18n();
  const be = locale === "be";
  const [period, setPeriod] = useState<1 | 3 | 7>(1);
  const [overview, setOverview] = useState<WorldTrendsOverview | null>(null);
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const updated = (event: Event) => {
      if (!(event instanceof CustomEvent) || event.detail?.monitorKey === "world_trends") setRevision(value => value + 1);
    };
    window.addEventListener("monitor:data-updated", updated);
    window.addEventListener("monitor:moderation-changed", updated);
    return () => { window.removeEventListener("monitor:data-updated", updated); window.removeEventListener("monitor:moderation-changed", updated); };
  }, []);
  useEffect(() => {
    let cancelled = false;
    setFetching(true); setError("");
    desktopApi.worldTrends(period).then(next => { if (!cancelled) setOverview(next); })
      .catch(reason => { if (!cancelled) setError(String(reason)); })
      .finally(() => { if (!cancelled) setFetching(false); });
    return () => { cancelled = true; };
  }, [period, revision]);
  const sources = overview?.sources.length ? overview.sources : catalog.map((source, index) => ({ id: -index - 1, name: source.name, domain: source.domain, day: 0, week: 0, month: 0, year: 0, allTime: 0 }));
  const updated = overview?.generatedAt ? new Date(overview.generatedAt).toLocaleString(formatLocale, { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Minsk" }) : null;
  return <div className="view-stack world-trends-view">
    <section className="view-heading world-heading"><div><div className="eyebrow dark">WORLD TRENDS</div><h2>{be ? "Сусветны інфармацыйны парадак дня" : "Мировая информационная повестка"}</h2><p>{sources.length} {be ? "рэдакцый · трэнд пацвярджаюць не менш за тры" : "редакций · тренд подтверждают не менее трёх"}{updated && <> · {updated} {be ? "па Мінску" : "по Минску"}</>}</p></div><button className="secondary-button" disabled={syncBusy} onClick={onSync}>{syncBusy ? (be ? "Абнаўленне…" : "Обновление…") : (be ? "Абнавіць" : "Обновить")}</button></section>
    {error && <div className="notice error" role="alert">{error}</div>}
    <VisualStories items={data?.visuals ?? []} maxItems={6} row />
    <section className="world-overview-grid">
      <article className="panel world-trends-panel" aria-label="World News Trends">
        <div className="panel-head world-panel-head"><div><h3>World News Trends</h3><p>{be ? "Галоўныя сюжэты і публікацыі рэдакцый, якія іх асвятляюць." : "Главные сюжеты и публикации редакций, которые их освещают."}</p></div><div className="period-selector compact" role="group" aria-label={be ? "Перыяд трэндаў" : "Период трендов"}>{([1, 3, 7] as const).map(days => <button key={days} className={period === days ? "active" : ""} aria-pressed={period === days} onClick={() => setPeriod(days)}>{days} {days === 1 ? (be ? "дзень" : "день") : (days === 3 ? (be ? "дні" : "дня") : (be ? "дзён" : "дней"))}</button>)}</div></div>
        <div className="story-list world-story-list" aria-busy={fetching}>
          {overview?.trends.map(trend => <article className="story-card world-story-card" key={trend.id}>
            <div className="world-trend-meta"><span className="status-pill">{trend.sourceCount} {be ? "рэдакцый" : "редакций"}</span><time dateTime={trend.lastSeenAt}>{new Date(trend.lastSeenAt).toLocaleDateString(formatLocale, { day: "numeric", month: "short" })}</time></div>
            <h4 className="story-title">{trend.title}</h4><p className="world-trend-summary">{trend.summary}</p>
            <div className="story-related">{trend.publications.map(item => <button key={item.documentUid} onClick={() => void desktopApi.openUrl(item.url)}><span>{item.source}</span><b>{item.title}</b></button>)}</div>
          </article>)}
          {!fetching && !overview?.trends.length && <div className="empty-state">{be ? "За абраны перыяд няма пацверджаных трэндаў." : "За выбранный период нет подтверждённых трендов."}</div>}
          {fetching && !overview && <div className="empty-state">{be ? "Загрузка трэндаў…" : "Загрузка трендов…"}</div>}
        </div>
      </article>
      <article className="panel world-publications-panel" aria-label={be ? "Публікацыі ў крыніцах" : "Публикации в источниках"}>
        <div className="panel-head"><div><h3>{be ? "Публікацыі ў крыніцах" : "Публикации в источниках"}</h3><p>{be ? "За апошнія 24 гадзіны · націсніце назву рэдакцыі." : "За последние 24 часа · нажмите название редакции."}</p></div></div>
        <div className="world-source-list">{sources.map(source => <SourceHeadlines key={source.id} source={source} revision={`${overview?.generatedAt ?? ""}:${revision}`} />)}</div>
      </article>
    </section>
    <section className="panel world-catalog-panel" aria-label={be ? "Крыніцы" : "Источники"}>
      <div className="panel-head"><div><h3>{be ? "Крыніцы" : "Источники"}</h3><p>{be ? "Унікальныя публікацыі паводле часу выхаду. Каталог абнаўляецца разам з маніторынгам." : "Уникальные публикации по времени выхода. Каталог обновляется вместе с мониторингом."}</p></div></div>
      <div className="table-wrap"><table className="sources-table world-source-table"><thead><tr><th>{be ? "Рэдакцыя" : "Редакция"}</th><th>1 {be ? "дзень" : "день"}</th><th>7 {be ? "дзён" : "дней"}</th><th>30 {be ? "дзён" : "дней"}</th><th>365 {be ? "дзён" : "дней"}</th><th>{be ? "Увесь час" : "Всё время"}</th></tr></thead><tbody>{sources.map(source => <tr key={source.id}><td><b>{source.name}</b><small>{source.domain}</small></td><td>{source.day}</td><td>{source.week}</td><td>{source.month}</td><td>{source.year}</td><td>{source.allTime}</td></tr>)}</tbody></table></div>
    </section>
    <section className="panel recent-panel"><div className="panel-head"><div><h3>{be ? "Апошнія матэрыялы" : "Последние материалы"}</h3><p>{be ? "Новыя публікацыі рэдакцый, у тым ліку па-за пацверджанымі трэндамі." : "Новые публикации редакций, в том числе вне подтверждённых трендов."}</p></div><button className="secondary-button" onClick={onOpenArchive}>{be ? "Перайсці ў архіў" : "Перейти в архив"}</button></div><div className="recent-list">{(data?.recent ?? []).map(item => <PublicationCard key={item.id} item={item} compact />)}{!loading && !data?.recent.length && <div className="empty-state">{be ? "Публікацый пакуль няма." : "Публикаций пока нет."}</div>}</div></section>
  </div>;
}
