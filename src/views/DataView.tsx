import { useEffect, useRef, useState } from "react";
import type { AdminSnapshot, DatabaseStats, RunSummary, SyncSettings } from "../types";
import { useI18n } from "../i18n";
import { useMonitorAccess } from "../access";
import { LNewsAssistant } from "../components/LNewsAssistant";
import { desktopApi } from "../api";
import { WorldSourceCatalog } from "../components/WorldSourceCatalog";
import { WorldBudgetPanel } from "../components/WorldBudgetPanel";
import { AdminNotebook } from "../components/AdminNotebook";
import { adminAccessAction, getAdminSnapshot, loadWorkroomConfig, loadWorkroomSession, publishDashboardFallback } from "../workroom";

export function DataView({
  monitorKey,
  stats,
  runs,
  busy,
  onImport,
  syncSettings,
  onSaveSyncSettings,
  onSyncNow,
  syncBusy,
  syncStatus,
}: {
  monitorKey: string;
  stats: DatabaseStats | null;
  runs: RunSummary[];
  busy: boolean;
  onImport: () => void;
  syncSettings: SyncSettings;
  onSaveSyncSettings: (value: SyncSettings) => void;
  onSyncNow: (value: SyncSettings) => void;
  syncBusy: boolean;
  syncStatus: string;
}) {
  const { t, formatLocale, locale } = useI18n();
  const access = useMonitorAccess();
  const [adminSnapshot, setAdminSnapshot] = useState<AdminSnapshot | null>(null);
  const [adminBusy, setAdminBusy] = useState(false);
  const [publishBusy, setPublishBusy] = useState(false);
  const [publishMessage, setPublishMessage] = useState("");
  const [publishError, setPublishError] = useState("");
  const publishFileRef = useRef<HTMLInputElement | null>(null);
  const [adminError, setAdminError] = useState("");
  const [performanceText, setPerformanceText] = useState<string | null>(null);
  const [performanceError, setPerformanceError] = useState("");
  const [performanceBusy, setPerformanceBusy] = useState(false);
  const loadPerformance = () => {
    setPerformanceBusy(true); setPerformanceError("");
    void desktopApi.performanceReport().then(setPerformanceText)
      .catch((reason) => setPerformanceError(String(reason)))
      .finally(() => setPerformanceBusy(false));
  };
  const be = locale === "be";
  const atx = {
    title: be ? "Карыстальнікі і доступ" : "Пользователи и доступ",
    pending: be ? "Запыты на доступ" : "Запросы на доступ",
    approve: be ? "Дазволіць" : "Разрешить",
    reject: be ? "Адхіліць" : "Отклонить",
    users: be ? "Карыстальнікі" : "Пользователи",
    access: be ? "Доступ" : "Доступ",
    admin: be ? "Адміністратар" : "Администратор",
    personalMonitors: be ? "Маніторынгі" : "Мониторинги",
    active: be ? "актыўны" : "активен",
    suspended: be ? "прыпынены" : "приостановлен",
    lastLogin: be ? "Апошні ўваход" : "Последний вход",
    lastActivity: be ? "Апошняя актыўнасць" : "Последняя активность",
    lastAuthorization: be ? "Апошняя аўтарызацыя" : "Последняя авторизация",
    monitors: be ? "Даступнасць маніторынгаў" : "Доступность мониторингов",
    works: be ? "Працуе" : "Работает",
    maintenance: be ? "Тэхнічныя работы" : "Технические работы",
    noRequests: be ? "Няма запытаў, якія чакаюць рашэння." : "Нет запросов, ожидающих решения.",
    refresh: be ? "Абнавіць" : "Обновить",
    delete: be ? "Выдаліць" : "Удалить",
    deleteRequestConfirm: be ? "Выдаліць гэты запыт на доступ?" : "Удалить этот запрос на доступ?",
    deleteUserConfirm: be ? "Цалкам выдаліць карыстальніка і яго ўліковы запіс? Гэта дзеянне нельга адмяніць." : "Полностью удалить пользователя и его учётную запись? Это действие нельзя отменить.",
  };
  const latest = runs[0] ?? null;
  const counts = new Map<string, number>();
  const recentRuns = runs.filter(run => {
    const group = run.collector === "api_assistant" ? `assistant:${run.collectorAssistantId ?? 1}` : "github";
    const count = counts.get(group) ?? 0; counts.set(group, count + 1); return count < 5;
  });
  const productionRuns = runs.filter((run) => run.dryRun === false).length;
  const [form, setForm] = useState(syncSettings);
  useEffect(() => setForm(syncSettings), [syncSettings]);
  useEffect(() => {
    if (!access.profile.isAdmin || adminBusy) return;
    let cancelled = false;
    let inFlight = false;
    const userId = access.session.userId;
    const poll = async () => {
      if (cancelled || inFlight || document.visibilityState !== "visible") return;
      const session = loadWorkroomSession();
      if (!session || session.userId !== userId) return;
      inFlight = true;
      try {
        const { snapshot } = await getAdminSnapshot(loadWorkroomConfig(), session);
        if (!cancelled) { setAdminSnapshot(snapshot); setAdminError(""); }
      } catch (reason) {
        if (!cancelled) setAdminError(String(reason));
      } finally { inFlight = false; }
    };
    void poll();
    const timer = window.setInterval(poll, 60_000);
    document.addEventListener("visibilitychange", poll);
    return () => { cancelled = true; window.clearInterval(timer); document.removeEventListener("visibilitychange", poll); };
  }, [access.profile.isAdmin, access.session.userId, adminBusy]);
  const formatDate = (value: string | null) => { if (!value) return "—"; const parsed = new Date(value); return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString(formatLocale); };
  const formatMode = (value: boolean | null) => value === true ? t("data.modeDry") : value === false ? t("data.modeProduction") : t("data.modeUnknown");
  async function refreshAdmin() {
    if (!access.profile.isAdmin) return;
    setAdminBusy(true); setAdminError("");
    try {
      const { snapshot } = await getAdminSnapshot(loadWorkroomConfig(), access.session);
      setAdminSnapshot(snapshot);
      await access.refreshAccess();
    } catch (reason) { setAdminError(String(reason)); }
    finally { setAdminBusy(false); }
  }
  async function adminAction(body: Record<string, unknown>) {
    setAdminBusy(true); setAdminError("");
    try {
      await adminAccessAction(loadWorkroomConfig(), access.session, body);
      await refreshAdmin();
    } catch (reason) { setAdminError(String(reason)); setAdminBusy(false); }
  }
  async function publishSelectedBundle(file: File) {
    setPublishBusy(true);
    setPublishMessage("");
    setPublishError("");
    try {
      const result = await publishDashboardFallback(loadWorkroomConfig(), access.session, file);
      setPublishMessage(result.status === "already_published"
        ? (be ? `Запуск №${result.runNumber} ужо апублікаваны ў Supabase.`
            : `Запуск №${result.runNumber} уже опубликован в Supabase.`)
        : (be ? `Запуск №${result.runNumber} апублікаваны для ўсіх аператараў. Публікацый: ${result.publications}.`
            : `Запуск №${result.runNumber} опубликован для всех операторов. Публикаций: ${result.publications}.`));
    } catch (reason) {
      setPublishError(String(reason));
    } finally {
      setPublishBusy(false);
    }
  }
  return <div className="view-stack">
    {access.profile.isAdmin && <section className="panel admin-access-panel">
      <div className="panel-head"><div><h3>{atx.title}</h3><p>{be ? "Одобрение новых операторов, роли и режим технических работ." : "Одобрение новых операторов, роли и режим технических работ."}</p></div><button className="secondary-button" disabled={adminBusy} onClick={refreshAdmin}>{adminBusy ? "…" : atx.refresh}</button></div>
      {adminError && <div className="notice error">{adminError}</div>}
      {adminSnapshot && <div className="admin-access-block">
        <h4>{be ? "Нагрузка Supabase" : "Нагрузка Supabase"}</h4>
        <p className="muted">{be ? "Гадзінныя сігналы PostgreSQL, не білінгавыя гігабайты." : "Почасовые показатели PostgreSQL, не биллинговые гигабайты."}</p>
        {adminSnapshot.resourceHealth?.latest ? <>
          <p>{be ? "Апошні замер" : "Последний замер"}: {formatDate(adminSnapshot.resourceHealth.latest.sampled_at)} · {be ? "Дакладных інтэрвалаў за 24 г" : "Валидных интервалов за 24 ч"}: {adminSnapshot.resourceHealth.valid_hours_24h}</p>
          {Date.now() - Date.parse(adminSnapshot.resourceHealth.latest.sampled_at) > 2 * 3600_000 && <p className="notice error">{be ? "Замеры састарэлі: праверце планавальнік." : "Замеры устарели: проверьте планировщик."}</p>}
          <p>SQL API: {adminSnapshot.resourceHealth.latest.api_per_hour?.toLocaleString(formatLocale) ?? "—"}/{be ? "г" : "ч"} · {be ? "Транзакцыі" : "Транзакции"}: {adminSnapshot.resourceHealth.latest.transactions_per_hour?.toLocaleString(formatLocale) ?? "—"}/{be ? "г" : "ч"} · {be ? "Медыяна" : "Медиана"}: {adminSnapshot.resourceHealth.latest.baseline_api?.toLocaleString(formatLocale) ?? "—"}</p>
          {adminSnapshot.resourceHealth.alerts_24h.length > 0 ? <div className="notice error">
            <b>{be ? "Папярэджанні за 24 гадзіны" : "Предупреждения за 24 часа"}: {adminSnapshot.resourceHealth.alerts_24h.length}</b>
            {adminSnapshot.resourceHealth.alerts_24h.map((item) => <p key={item.sampled_at}>{formatDate(item.sampled_at)} · {item.alert === "api_absolute" ? "SQL API ≥ 6000/ч" : item.alert === "api_spike" ? (be ? "Рост SQL API ў 3 разы" : "Рост SQL API в 3 раза") : item.alert === "transactions_absolute" ? (be ? "Транзакцыі ≥ 20000/г" : "Транзакции ≥ 20000/ч") : (be ? "Анамалія нагрузкі" : "Аномалия нагрузки")} · SQL API: {item.api_per_hour ?? "—"} · {be ? "Транзакцыі" : "Транзакции"}: {item.transactions_per_hour ?? "—"}</p>)}
          </div> : <p className="muted">{adminSnapshot.resourceHealth.valid_hours_24h === 0 ? (be ? "Назапашванне даных: пакуль няма поўнага інтэрвалу." : "Накопление данных: пока нет полного интервала.") : (be ? "Парогавых анамалій у даступных замерах няма." : "Пороговых аномалий в доступных замерах нет.")}</p>}
        </> : <p className="muted">{be ? "Даныя часова недаступныя." : "Данные временно недоступны."}</p>}
        <p className="muted">{be ? "Фактычныя квоты Egress і Logs Ingest правярайце ў Supabase → Usage." : "Фактические квоты Egress и Logs Ingest проверяйте в Supabase → Usage."}</p>
      </div>}
      {adminSnapshot && !adminSnapshot.presenceAvailable && <p className="muted">{be ? "Даныя пра наведванне часова недаступныя." : "Данные о посещениях временно недоступны."}</p>}
      <p className="muted">{be ? "Даты ўваходу і актыўнасці з’яўляюцца пасля абнаўлення праграмы ў карыстальніка; — азначае, што падзея яшчэ не зафіксаваная." : "Даты входа и активности появляются после обновления приложения у пользователя; — означает, что событие ещё не зафиксировано."}</p>
      <div className="admin-access-grid">
        <div className="admin-access-block"><h4>{atx.pending}</h4>{(adminSnapshot?.requests.filter((item) => item.status === "pending").length ?? 0) === 0 ? <p className="muted">{atx.noRequests}</p> : adminSnapshot?.requests.filter((item) => item.status === "pending").map((item) => <div className="admin-request-row" key={item.id}><div><b>{item.displayName}</b><span>{item.email} · {item.locale.toUpperCase()}</span></div><div><button className="primary-button small-button" disabled={adminBusy} onClick={() => adminAction({ action: "review_request", request_id: item.id, decision: "approved" })}>{atx.approve}</button><button className="ghost-button small-button" disabled={adminBusy} onClick={() => adminAction({ action: "review_request", request_id: item.id, decision: "rejected" })}>{atx.reject}</button><button className="text-danger small-button" disabled={adminBusy} onClick={() => { if (window.confirm(atx.deleteRequestConfirm)) void adminAction({ action: "delete_request", request_id: item.id }); }}>{atx.delete}</button></div></div>)}</div>
        <div className="admin-access-block"><h4>{atx.monitors}</h4>{adminSnapshot?.monitors.map((item) => <div className="admin-monitor-row" key={item.monitorKey}><div><b>{item.monitorKey === "social_economic" ? "SEP-Monitor" : item.monitorKey === "lukashenko" ? "L-Monitor" : item.monitorKey === "world_trends" ? "World Trends" : item.monitorKey === "w_review" ? "W-Review" : item.monitorKey === "event_trace" ? (be ? "Падзея" : "Событие") : item.monitorKey === "tiktok" ? (be ? "Сеткі" : "Сети") : item.monitorKey === "bank_bb" ? (be ? "Банкі" : "Банки") : item.monitorKey}</b><span>{item.enabled ? atx.works : atx.maintenance}</span></div><label className="toggle-label"><input type="checkbox" checked={item.enabled} disabled={adminBusy} onChange={(e) => adminAction({ action: "set_monitor", monitor_key: item.monitorKey, enabled: e.target.checked, maintenance_message_ru: item.maintenanceMessageRu, maintenance_message_be: item.maintenanceMessageBe })} /><span>{item.enabled ? atx.works : atx.maintenance}</span></label></div>)}</div>
      </div>
      <div className="admin-user-list"><h4>{atx.users}</h4><p className="admin-user-access-note">{be ? "Персанальныя правы можна задаваць загадзя. Яны дзейнічаюць толькі калі адпаведны маніторынг глабальна ўключаны вышэй." : "Персональные права можно назначать заранее. Они действуют только когда соответствующий мониторинг глобально включён выше."}</p>{adminSnapshot?.users.map((item) => {
        const monitorItems = adminSnapshot.monitors;
        return <div className="admin-user-row" key={item.id}>
          <div className="admin-user-main"><b>{item.displayName}</b><span>{item.email} · {item.status === "active" ? atx.active : atx.suspended}</span><span>{atx.lastLogin}: {formatDate(item.lastOpenedAt)}</span><span>{atx.lastActivity}: {formatDate(item.lastActiveAt)}</span><span>{atx.lastAuthorization}: {formatDate(item.lastSignInAt)}</span></div>
          <div className="admin-user-monitor-access" aria-label={atx.personalMonitors}>
            {item.isAdmin
              ? <span className="muted">{be ? "Усе маніторынгі" : "Все мониторинги"}</span>
              : monitorItems.map((monitor) => {
                  const granted = adminSnapshot.userMonitors.find((entry) => entry.userId === item.id && entry.monitorKey === monitor.monitorKey)?.enabled === true;
                  const label = monitor.monitorKey === "social_economic" ? "SEP" : monitor.monitorKey === "lukashenko" ? "L" : monitor.monitorKey === "world_trends" ? "World Trends" : monitor.monitorKey === "w_review" ? "W-Review" : monitor.monitorKey === "event_trace" ? (be ? "Падзея" : "Событие") : monitor.monitorKey === "tiktok" ? (be ? "Сеткі" : "Сети") : monitor.monitorKey === "bank_bb" ? (be ? "Банкі" : "Банки") : monitor.monitorKey;
                  return <label key={monitor.monitorKey} title={!monitor.enabled ? (be ? "Маніторынг глабальна адключаны" : "Мониторинг глобально отключён") : ""}>
                    <input
                      type="checkbox"
                      checked={granted}
                      disabled={adminBusy}
                      onChange={(e) => adminAction({ action: "set_user_monitor", user_id: item.id, monitor_key: monitor.monitorKey, enabled: e.target.checked })}
                    />
                    {label}
                  </label>;
                })}
          </div>
          <label><input type="checkbox" checked={item.status === "active"} disabled={adminBusy || item.id === access.profile.id} onChange={(e) => adminAction({ action: "set_user_access", user_id: item.id, enabled: e.target.checked })} />{atx.access}</label>
          <label><input type="checkbox" checked={item.isAdmin} disabled={adminBusy || item.id === access.profile.id} onChange={(e) => adminAction({ action: "set_admin", user_id: item.id, is_admin: e.target.checked })} />{atx.admin}</label>
          <button className="text-danger small-button" disabled={adminBusy || item.id === access.profile.id} onClick={() => { if (window.confirm(atx.deleteUserConfirm)) void adminAction({ action: "delete_user", user_id: item.id }); }}>{atx.delete}</button>
        </div>;
      })}</div>
    </section>}
    <section className="hero data-hero"><div><div className="eyebrow">{t("data.eyebrow")}</div><h2>{t("data.title")}</h2><p>{t("data.subtitle")}</p></div><button className="import-button" onClick={onImport} disabled={busy}>{busy ? t("data.importing") : t("data.import")}</button></section>
    {monitorKey === "world_trends" && <WorldBudgetPanel refreshToken={`${syncBusy}:${latest?.id??''}`} />}
    {monitorKey === "social_economic" && access.profile.isAdmin && <section className="panel">
      <div className="panel-head"><div><h3>{be ? "Рэзервовая дастаўка праз Supabase" : "Резервная доставка через Supabase"}</h3>
        <p>{be ? "Калі GitHub Actions не сабраў бандл, апублікуйце правераны ZIP у прыватнае сховішча для аўтаматычнай сінхранізацыі карыстальнікаў."
              : "Если GitHub Actions не собрал бандл, опубликуйте готовый ZIP в приватное хранилище для автоматической синхронизации пользователей."}</p></div>
        <button className="secondary-button" disabled={publishBusy} onClick={() => publishFileRef.current?.click()}>
          {publishBusy ? "…" : (be ? "Апублікаваць ZIP" : "Опубликовать ZIP")}
        </button>
      </div>
      <input ref={publishFileRef} type="file" accept=".zip,application/zip" style={{ display: "none" }}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void publishSelectedBundle(file);
        }} />
      {publishError && <div className="notice error">{publishError}</div>}
      {publishMessage && <div className="notice success">{publishMessage}</div>}
    </section>}
    <section className="panel sync-panel">
      <div className="panel-head"><div><h3>{t("data.syncTitle")}</h3><p>{t("data.syncHelp")}</p></div><span className={`sync-state ${syncBusy ? "working" : ""}`}>{syncBusy ? t("data.syncing") : syncStatus || t("status.notConfigured")}</span></div>
      <div className="sync-form">
        <div className="sync-server-managed"><b>{be ? "Серверная сінхранізацыя" : "Серверная синхронизация"}</b><span>{be ? "GitHub-токен захоўваецца ў Supabase і не перадаецца на гэты камп’ютар." : "GitHub-токен хранится в Supabase и не передаётся на этот компьютер."}</span></div>
        <label className="sync-interval"><span>{t("data.interval")}</span><select value={form.intervalMinutes} onChange={(event) => setForm({ ...form, intervalMinutes: Number(event.target.value) })}><option value={15}>{t("data.minutes", { count: 15 })}</option><option value={30}>{t("data.minutes", { count: 30 })}</option><option value={60}>{t("data.minutes", { count: 60 })}</option></select></label>
        <label className="toggle-label"><input type="checkbox" checked={form.autoSync} onChange={(event) => setForm({ ...form, autoSync: event.target.checked })} /><span>{t("data.automatic")}</span></label>
        <button className="secondary-button" onClick={() => onSaveSyncSettings(form)}>{t("data.save")}</button>
        <button className="primary-button" onClick={() => { onSaveSyncSettings(form); onSyncNow(form); }} disabled={syncBusy}>{syncBusy ? t("data.checking") : t("data.syncNow")}</button>
      </div>
      <div className="sync-note">{t("data.syncNote")}</div>
    </section>
    {monitorKey === "lukashenko" && <LNewsAssistant importedRuns={runs} onSync={() => onSyncNow(form)} syncBusy={syncBusy} />}
    <section className="kpi-grid"><article className="kpi"><strong>{stats?.runs ?? "—"}</strong><span>{t("data.importedRuns")}</span></article><article className="kpi"><strong>{stats?.documents ?? "—"}</strong><span>{t("data.uniquePublications")}</span></article><article className="kpi"><strong>{stats?.sources ?? "—"}</strong><span>{t("data.sources")}</span></article><article className="kpi"><strong>{productionRuns}</strong><span>{t("data.productionRuns")}</span></article><article className="kpi"><strong>{latest?.collector === "api_assistant" ? (latest.collectorAssistantId===3?`YE · #${latest.collectorNumber}`:`П${latest.collectorAssistantId ?? 1} · #${latest.collectorNumber}`) : latest?.runNumber ?? "—"}</strong><span>{t("data.latestRun")}</span></article></section>
    <section className="panel">
      <div className="panel-head">
        <div>
          <h3>{t("data.runsTitle")}</h3>
          {recentRuns.length > 0 && <p>{t("data.runsShown", { shown: recentRuns.length, total: stats?.runs ?? runs.length })}</p>}
        </div>
        <span className="badge">{t("data.contract")}</span>
      </div>
      <div className="table-wrap"><table>
        <thead><tr><th>{t("data.run")}</th><th>{t("data.mode")}</th><th>{t("data.start")}</th><th>{t("data.publications")}</th><th>{t("data.sourcesCol")}</th><th>{t("data.imported")}</th></tr></thead>
        <tbody>{recentRuns.length === 0 ? <tr><td colSpan={6} className="empty">{t("data.noBundles")}</td></tr> : recentRuns.map((run) => <tr key={run.id}>
          <td><b>{run.collector === "api_assistant" ? `${run.collectorAssistantId===3?"Yesterday's Express":`Помощник ${run.collectorAssistantId ?? 1}`} #${run.collectorNumber ?? "—"}` : `GitHub #${run.runNumber ?? "—"}`}</b><small>{run.monitorKey === "social_economic" ? t("data.monitorSocial") : run.monitorName}</small></td>
          <td><span className={`mode mode-${run.dryRun === true ? "dry" : run.dryRun === false ? "prod" : "unknown"}`}>{formatMode(run.dryRun)}</span></td>
          <td>{formatDate(run.startedAt)}</td><td>{run.publications}</td><td>{run.sourcesInCoverage}</td><td>{formatDate(run.importedAt)}</td>
        </tr>)}</tbody>
      </table></div>
    </section>
    {monitorKey === "world_trends" && <WorldSourceCatalog />}
    <section className="panel db-path">
      <span>{t("data.sqliteShared")}</span><code title={stats?.databasePath}>{stats?.databasePath ?? t("status.initializing")}</code>
      {stats?.databasePath && <details className="sync-note">
        <summary>{be ? "Журнал павольных аперацый" : "Журнал медленных операций"}</summary>
        <p>{be ? "Лакальны файл побач з SQLite. Запісваюцца толькі назвы аперацый і працягласць ад 150 мс; памер абмежаваны 1 МБ." : "Локальный файл рядом с SQLite. Записываются только названия операций и длительность от 150 мс; размер ограничен 1 МБ."}</p>
        <code>{stats.databasePath.replace(/[^/\\]+$/, "monitor-performance.log")}</code>
        <div className="sync-form">
          <button type="button" className="secondary-button" disabled={performanceBusy} onClick={loadPerformance}>
            {performanceBusy ? (be ? "Загрузка…" : "Загрузка…") : (be ? "Паказаць вынікі за 24 гадзіны" : "Показать задержки за 24 часа")}
          </button>
          {performanceText && <button type="button" className="secondary-button" onClick={() => {
            void desktopApi.writeClipboardText(performanceText);
          }}>{be ? "Скапіяваць зводку" : "Скопировать сводку"}</button>}
        </div>
        {performanceError && <p role="alert" className="error-text">{performanceError}</p>}
        {performanceText && <pre className="performance-summary" style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{performanceText}</pre>}
      </details>}
    </section>
    {access.profile.isAdmin && <AdminNotebook session={access.session} be={be}/>} 
  </div>;
}
