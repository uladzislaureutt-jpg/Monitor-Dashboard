import { useEffect, useState } from "react";
import { desktopApi } from "../api";
import type { DashboardOverview, PublicationSummary, WorldBelarusPublication, WorldSourceStats, WorldTrendsOverview } from "../types";
import { useI18n } from "../i18n";
import { PublicationCard } from "../components/PublicationCard";
import { VisualStories } from "../components/VisualStories";
import catalog from "../worldSources.json";

function BelarusMedia({ items }: { items: WorldBelarusPublication[] }) {
  const { locale, formatLocale } = useI18n();
  if (!items.length) return null;
  const be = locale === "be";
  const types = be
    ? { fact: "Паведамленне рэдакцыі", statement: "Заява", analysis: "Аўтарскі аналіз", unconfirmed: "Непацверджанае паведамленне" }
    : { fact: "Сообщение редакции", statement: "Заявление", analysis: "Авторский анализ", unconfirmed: "Неподтверждённое сообщение" };
  const access = be
    ? { full_text: "Поўны тэкст захаваны", excerpt: "Даступны фрагмент", headline_lead: "Даступныя загаловак і лід", headline: "Даступны загаловак" }
    : { full_text: "Полный текст сохранён", excerpt: "Доступен фрагмент", headline_lead: "Доступны заголовок и лид", headline: "Доступен заголовок" };
  return <section className="panel world-trends-panel" aria-labelledby="world-belarus-title">
    <div className="panel-head"><h3 id="world-belarus-title">{be ? "Беларусь у выбраных сусветных СМІ" : "Беларусь в выбранных мировых СМИ"}</h3></div>
    <div className="story-list world-story-list">
      {items.map(item => {
        const time = item.publishedAt ?? item.observedAt;
        return <article className="story-card world-story-card" key={item.documentId}>
          <div className="world-trend-meta"><span>{item.source} · {types[item.kind]}</span>
            <time dateTime={time}>{!item.publishedAt && (be ? "Знойдзена " : "Найдено ")}
              {new Date(time).toLocaleDateString(formatLocale, { dateStyle: "medium", timeZone: "Europe/Minsk" })}
            </time></div>
          <h4 className="story-title">{item.information}</h4>
          <p className="world-trend-summary"><strong>{be ? "Падстава для ўключэння" : "Основание включения"}</strong> · {item.reason}</p>
          <div className="story-related"><button onClick={() => void desktopApi.openUrl(item.url)}><span>{access[item.textStatus]}</span><b>{item.title}</b></button></div>
          {item.translationStatus !== "translated" && <p className="muted">{be ? "Пераклад загалоўка і ліда яшчэ не пацверджаны." : "Перевод заголовка и лида ещё не подтверждён."}</p>}
          {item.lead?.trim() ? <p className="world-trend-summary">{item.lead}</p> : item.textStatus === "headline_lead" && <p className="muted">{be ? "Лід не перададзены ў гэтым выпуску." : "Лид не передан в этом выпуске."}</p>}
        </article>;
      })}
    </div>
  </section>;
}

function SourceHeadlines({ source, belarusItems, revision }: {
  source: WorldSourceStats; belarusItems: WorldBelarusPublication[]; revision: string | null;
}) {
  const { locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<PublicationSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    setItems([]); setOffset(0); setTotal(0); setError(""); setLoading(false);
  }, [revision, source.name, source.day]);
  useEffect(() => {
    if (!open || !source.day || items.length > offset) return;
    let cancelled = false;
    setLoading(true); setError("");
    desktopApi.archive({ monitorKey: "world_trends", source: source.name, periodDays: 1, limit: 50, offset })
      .then(page => { if (!cancelled) { setItems(old => offset ? [...old, ...page.items] : page.items); setTotal(page.total); } })
      .catch(reason => { if (!cancelled) setError(String(reason)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, offset, revision, source.name, source.day]);
  return <details className="world-source-headlines" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span className="world-source-arrow" aria-hidden="true">›</span><b>{source.name}</b><strong>{source.day + belarusItems.length}</strong></summary>
    {open && <div className="world-source-articles">
      {belarusItems.map(item => <button key={item.documentId} className="world-headline" onClick={() => void desktopApi.openUrl(item.url)}>{item.title}</button>)}
      {items.map(item => <button key={item.documentUid} className="world-headline" onClick={() => void desktopApi.openUrl(item.url)}>{item.title}</button>)}
      {error && <p role="alert" className="notice error">{error}</p>}
      {loading && <p className="muted">{locale === "be" ? "Загрузка…" : "Загрузка…"}</p>}
      {!loading && !error && !items.length && !belarusItems.length && <p className="muted">{locale === "be" ? "За апошнія суткі публікацый няма." : "За последние сутки публикаций нет."}</p>}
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
  const sourceRows = sources.map(source => ({
    source,
    belarusItems: (overview?.belarusMedia ?? []).filter(item => item.source === source.name && item.addsToSourceDay),
  })).filter(({ source, belarusItems }) => source.day > 0 || belarusItems.length > 0);
  const updated = overview?.generatedAt ? new Date(overview.generatedAt).toLocaleString(formatLocale, { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Minsk" }) : null;
  return <div className="view-stack world-trends-view">
    <section className="view-heading world-heading"><div><div className="eyebrow dark">WORLD TRENDS</div><h2>{be ? "Сусветны інфармацыйны парадак дня" : "Мировая информационная повестка"}</h2><p>{sources.length} {be ? "рэдакцый · трэнд пацвярджаюць не менш за тры" : "редакций · тренд подтверждают не менее трёх"}{updated && <> · {updated} {be ? "па Мінску" : "по Минску"}</>}</p></div><button className="secondary-button" disabled={syncBusy} onClick={onSync}>{syncBusy ? (be ? "Абнаўленне…" : "Обновление…") : (be ? "Абнавіць" : "Обновить")}</button></section>
    {error && <div className="notice error" role="alert">{error}</div>}
    <VisualStories items={data?.visuals ?? []} maxItems={6} diverse />
    <section className="world-overview-grid">
      <article className="panel world-trends-panel" aria-label="World News Trends">
        <div className="panel-head world-panel-head"><div><h3>World News Trends</h3><p>{be ? "Галоўныя сюжэты і публікацыі рэдакцый, якія іх асвятляюць." : "Главные сюжеты и публикации редакций, которые их освещают."}</p></div><div className="period-selector compact" role="group" aria-label={be ? "Перыяд трэндаў" : "Период трендов"}>{([1, 3, 7] as const).map(days => <button key={days} className={period === days ? "active" : ""} aria-pressed={period === days} onClick={() => setPeriod(days)}>{days} {days === 1 ? (be ? "дзень" : "день") : (days === 3 ? (be ? "дні" : "дня") : (be ? "дзён" : "дней"))}</button>)}</div></div>
        <div className="story-list world-story-list" aria-busy={fetching}>
          {overview?.trends.map(trend => <article className="story-card world-story-card" key={trend.id}>
            <div className="world-trend-meta"><span className="status-pill">{trend.sourceCount} {be ? "рэдакцый" : "редакций"}</span><time dateTime={trend.lastSeenAt}>{new Date(trend.lastSeenAt).toLocaleDateString(formatLocale, { day: "numeric", month: "short" })}</time></div>
            <h4 className="story-title">{trend.title}</h4><p className="world-trend-summary">{trend.summary}</p>
            <div className="story-related">{trend.publications.map(item => <button key={item.documentUid} onClick={() => void desktopApi.openUrl(item.url)}><span>{item.source}{item.hasFullText && <small title={be ? "Поўны тэкст захаваны для працы ў аглядзе" : "Полный текст сохранён для работы в обзоре"}> · {be ? "тэкст захаваны" : "текст сохранён"}</small>}</span><b>{item.title}</b></button>)}</div>
          </article>)}
          {!fetching && !overview?.trends.length && <div className="empty-state">{be ? "За абраны перыяд няма пацверджаных трэндаў." : "За выбранный период нет подтверждённых трендов."}</div>}
          {fetching && !overview && <div className="empty-state">{be ? "Загрузка трэндаў…" : "Загрузка трендов…"}</div>}
        </div>
      </article>
      <article className="panel world-publications-panel" aria-label={be ? "Публікацыі ў крыніцах" : "Публикации в источниках"}>
        <div className="panel-head"><div><h3>{be ? "Публікацыі ў крыніцах" : "Публикации в источниках"}</h3><p>{be ? "Трэнды і матэрыялы пра Беларусь за 24 гадзіны. Без даты публікацыі — паводле першага выяўлення." : "Тренды и материалы о Беларуси за 24 часа. Без даты публикации — по первому обнаружению."}</p></div></div>
        <div className="world-source-list">{sourceRows.map(({ source, belarusItems }) => <SourceHeadlines key={source.id} source={source} belarusItems={belarusItems} revision={`${overview?.generatedAt ?? ""}:${revision}`} />)}
          {!sourceRows.length && !fetching && overview && <p className="muted">{be ? "За апошнія 24 гадзіны публікацый няма." : "За последние 24 часа публикаций нет."}</p>}
        </div>
      </article>
    </section>
    <BelarusMedia items={overview?.belarusMedia ?? []} />
    <section className="panel recent-panel"><div className="panel-head"><div><h3>{be ? "Апошнія матэрыялы" : "Последние материалы"}</h3><p>{be ? "Адабраныя публікацыі пацверджаных трэндаў. Архіў і даступныя поўныя тэксты захоўваюцца ў праграме бестэрмінова." : "Отобранные публикации подтверждённых трендов. Архив и доступные полные тексты сохраняются в приложении бессрочно."}</p></div><button className="secondary-button" onClick={onOpenArchive}>{be ? "Перайсці ў архіў" : "Перейти в архив"}</button></div><div className="recent-list">{(data?.recent ?? []).map(item => <PublicationCard key={item.id} item={item} compact />)}{!loading && !data?.recent.length && <div className="empty-state">{be ? "Публікацый пакуль няма." : "Публикаций пока нет."}</div>}</div></section>
  </div>;
}

