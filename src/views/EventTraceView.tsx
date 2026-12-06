import { useEffect, useRef, useState, type FormEvent } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { desktopApi } from "../api";
import { eventRun, type EventRun } from "../eventTrace";
import { makeEventReport, type ReportPart } from "../eventReport";
import { formatEventDate, QUICK_EVENT_PERIODS, quickEventRange, type QuickEventPeriodDays } from "../eventPeriod";
import { useI18n } from "../i18n";

const LIMIT = 500;
type PeriodMode = QuickEventPeriodDays | "custom" | null;

export function EventTraceView() {
  const { locale } = useI18n();
  const be = locale === "be";
  const [task, setTask] = useState("");
  const [from, setFrom] = useState("");
  const [through, setThrough] = useState("");
  const [periodMode, setPeriodMode] = useState<PeriodMode>(null);
  const [run, setRun] = useState<EventRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState("");
  const submitGuard = useRef(false);
  const retryId = useRef<{ fingerprint: string; id: string } | null>(null);
  const resumeId = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void eventRun({ action: "latest" }, controller.signal).then((value) => {
      if (!value || controller.signal.aborted) return;
      setRun(value);
      setTask(value.task);
      setFrom(value.options.from || "");
      setThrough(value.options.through === value.options.from ? "" : value.options.through || "");
      setPeriodMode("custom");
    }).catch((reason) => {
      if (!controller.signal.aborted) setError(String(reason.message || "read_failed"));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);

  const runId = run?.id;
  const running = run?.status === "running";
  const formBusy = loading || submitting || running || clearing;
  const validPeriod = Boolean(from && (!through || from <= through));
  useEffect(() => {
    if (!runId || !running) return;
    const controller = new AbortController();
    let timer = 0;
    async function update() {
      try {
        const value = await eventRun({ action: "status", id: runId! }, controller.signal);
        if (controller.signal.aborted) return;
        if (value) setRun(value);
        setError("");
        if (value?.status !== "running") return;
      } catch (reason) {
        if (controller.signal.aborted) return;
        const code = reason instanceof Error ? reason.message : "read_failed";
        setError(code);
        if (code === "unauthorized" || code === "access_denied") return;
      }
      if (!controller.signal.aborted) timer = window.setTimeout(update, 3000);
    }
    timer = window.setTimeout(update, 2600);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [runId, running]);

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitGuard.current || !task.trim() || !validPeriod || formBusy) return;
    submitGuard.current = true;
    setSubmitting(true);
    setError("");
    const fingerprint = JSON.stringify([task.trim(), from, through, locale]);
    if (retryId.current?.fingerprint !== fingerprint) retryId.current = { fingerprint, id: crypto.randomUUID() };
    try {
      const next = await eventRun({ action: "start", id: retryId.current.id, task, from, through, locale });
      if (!next) throw new Error("start_failed");
      setRun(next);
      retryId.current = null;
    } catch (reason) { setError(reason instanceof Error ? reason.message : "start_failed"); }
    finally { setSubmitting(false); submitGuard.current = false; }
  }

  async function clearRun() {
    if (!runId || formBusy || submitGuard.current) return;
    submitGuard.current = true;
    setClearing(true);
    setError("");
    try {
      await eventRun({ action: "clear", id: runId });
      retryId.current = null;
      setRun(null);
      setTask("");
      setFrom("");
      setThrough("");
      setPeriodMode(null);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "clear_failed"); }
    finally { setClearing(false); submitGuard.current = false; }
  }
  async function resumeRun() {
    if (!runId || formBusy || submitGuard.current) return;
    submitGuard.current = true; setSubmitting(true); setError("");
    resumeId.current ||= crypto.randomUUID();
    try {
      const next = await eventRun({ action: "resume", id: runId, requestId: resumeId.current });
      if (!next) throw Error("resume_failed");
      setRun(next); resumeId.current = null;
    } catch (reason) { setError(reason instanceof Error ? reason.message : "resume_failed"); }
    finally { setSubmitting(false); submitGuard.current = false; }
  }

  function choosePreset(days: QuickEventPeriodDays) {
    const dates = quickEventRange(days);
    setFrom(dates.from);
    setThrough(dates.through);
    setPeriodMode(days);
  }

  const result = run?.result;
  const report = run && result?.entries.length ? makeEventReport(run, locale) : null;
  const title = be ? "Падзея" : "Событие";

  function parts(items: ReportPart[]) {
    return items.map((part, index) => part.url
      ? <button key={index} className="link-button" type="button" onClick={() => {
          void desktopApi.openUrl(part.url!).catch(() => setError("open_failed"));
        }}>{part.text}</button>
      : <span key={index}>{part.text}</span>);
  }

  async function exportDocx() {
    if (!report) return;
    setError("");
    try {
      const path = await save({ defaultPath: be ? "Падзея.docx" : "Событие.docx", filters: [{ name: "Word", extensions: ["docx"] }] });
      if (path) await desktopApi.exportEventReport(path, report);
    } catch { setError("export_failed"); }
  }

  const labels = {
    search: be ? "Пошук публікацый" : "Поиск публикаций",
    sources: be ? "Праверка старонак і спасылак" : "Проверка страниц и ссылок",
    reserve: be ? "Дадатковы пошук" : "Дополнительный поиск",
    summary: be ? "Фарміраванне выніку" : "Формирование результата",
    done: be ? "Гатова" : "Готово",
  };
  const errors: Record<string, string> = {
    unauthorized: be ? "Увайдзіце ў свой уліковы запіс." : "Войдите в свою учётную запись.",
    access_denied: be ? "Для вашага ўліковага запісу няма доступу да гэтай укладкі." : "У вашей учётной записи нет доступа к этой вкладке.",
    export_failed: be ? "Не ўдалося захаваць DOCX." : "Не удалось сохранить DOCX.",
    open_failed: be ? "Не ўдалося адкрыць спасылку." : "Не удалось открыть ссылку.",
    date_required: be ? "Пазначце дату публікацый." : "Укажите дату публикаций.",
    clear_failed: be ? "Не ўдалося ачысціць заданне і вынік." : "Не удалось очистить задачу и результат.",
    clear_unavailable: be ? "Ачысціць можна завершанае заданне." : "Очистить можно завершённую задачу.",
    resume_unavailable: be ? "Гэтую праверку больш нельга працягнуць. Захаваны сабраны вынік." : "Эту проверку больше нельзя продолжить. Собранный результат сохранён.",
    resume_failed: be ? "Не ўдалося працягнуць праверку." : "Не удалось продолжить проверку.",
  };
  const warnings: string[] = (result?.warnings || []).map((warning) => {
    if (warning === "origin_unresolved") return be ? "Праверка паходжання не завершаная. Нявырашаныя звёны прыведзеныя ў справаздачы." : "Проверка происхождения не завершена. Неразрешённые звенья приведены в отчёте.";
    if (warning === "deadline") return be ? "Час пошуку скончыўся. Паказаны сабраныя матэрыялы." : "Время поиска истекло. Показаны собранные материалы.";
    if (warning === "summary_unavailable") return be ? "Рэзюмэ недаступнае. Храналогія захаваная." : "Резюме недоступно. Хронология сохранена.";
    if (warning === "bright_unavailable") return be ? "Рэзервовы пошук Bright Data спрацаваў часткова." : "Резервный поиск Bright Data сработал частично.";
    if (warning === "access_pending") return be ? "Збор крыніц яшчэ выконваецца. Можна працягнуць праверку з захаванага месца." : "Сбор источников ещё выполняется. Можно продолжить проверку с сохранённого места.";
    if (warning === "access_uncertain") return be ? "Для часткі рэзервовых запытаў вынік не вызначаны; паўторны запуск аўтаматычна не робіцца." : "Для части резервных запросов результат не определён; автоматический повторный запуск не выполняется.";
    return be ? "Частка пошукавых запытаў не выкананая." : "Часть поисковых запросов не выполнена.";
  });
  const newsStatus = result?.search?.newscatcherStatus;
  const newsNotices = {
    rate_limit: be ? "Newscatcher дасягнуў ліміту частаты запытаў." : "Newscatcher достиг лимита частоты запросов.",
    partial: be ? "Вынікі Newscatcher ахопліваюць частку перыяду. Для ранніх публікацый звузьце даты." :
      "Выдача Newscatcher охватывает часть периода. Для поиска ранних публикаций сузьте даты.",
    unavailable: be ? "Частка запытаў да Newscatcher не выкананая." : "Часть запросов к Newscatcher не выполнена.",
  };
  if (newsStatus) warnings.push(newsNotices[newsStatus]);

  return <section className="event-trace-view">
    <h1>{title}</h1>
    {error && <div role="alert" className="notice error">{errors[error] || (be ? "Не ўдалося атрымаць вынік. Паспрабуйце яшчэ раз." : "Не удалось получить результат. Попробуйте ещё раз.")}</div>}
    <div className="event-trace-columns">
      <form className="panel event-trace-input" onSubmit={start}>
        <label htmlFor="event-task"><b>{be ? "Заданне" : "Задача"}</b></label>
        <textarea id="event-task" rows={6} maxLength={LIMIT} value={task} disabled={formBusy} onChange={(event) => setTask(event.target.value)}
          placeholder={be ? "Што адбылося і якую інфармацыю трэба прасачыць? Можна ўставіць спасылку." : "Что произошло и какую информацию нужно проследить? Можно вставить ссылку."} />
        <small className="muted event-trace-count">{task.length} / {LIMIT}</small>
        <fieldset className="event-trace-period" disabled={formBusy}>
          <legend>{be ? "Перыяд публікацый" : "Период публикаций"}</legend>
          <div className="event-trace-presets" role="group" aria-label={be ? "Хуткі выбар перыяду" : "Быстрый выбор периода"}>
            {QUICK_EVENT_PERIODS.map((days) => <button key={days} type="button"
              className={`event-trace-preset${periodMode === days ? " active" : ""}`}
              aria-pressed={periodMode === days} onClick={() => choosePreset(days)}>
              {days} {be ? (days === 1 ? "дзень" : "дзён") : (days === 1 ? "день" : days === 3 ? "дня" : "дней")}
            </button>)}
            <button type="button" className={`event-trace-preset${periodMode === "custom" ? " active" : ""}`}
              aria-pressed={periodMode === "custom"} onClick={() => setPeriodMode("custom")}>
              {be ? "Свой" : "Свой"}
            </button>
          </div>
          {periodMode === "custom" ? <>
            <div className="event-trace-date-fields">
              <label htmlFor="event-from">{be ? "Ад *" : "От *"}
                <input id="event-from" type="date" required value={from} max={through || undefined} onChange={(event) => setFrom(event.target.value)} />
              </label>
              <label htmlFor="event-through">{be ? "Да" : "До"}
                <input id="event-through" type="date" value={through} min={from || undefined} onChange={(event) => setThrough(event.target.value)} />
              </label>
            </div>
            <small className="event-trace-period-note">{be
              ? "Дата «Ад» абавязковая. Без даты «Да» пошук ідзе толькі за выбраны дзень."
              : "Дата «От» обязательна. Без даты «До» поиск идёт только за выбранный день."}</small>
          </> : periodMode !== null ? <>
            <div className="event-trace-period-summary" aria-live="polite">
              {be ? "Абраны перыяд: " : "Выбранный период: "}
              <strong>{formatEventDate(from)}{from !== through ? ` — ${formatEventDate(through)}` : ""}</strong>
            </div>
            <small className="event-trace-period-note">{be
              ? "Хуткія перыяды ўключаюць сённяшні дзень па Мінску. Для мінулых падзей абярыце «Свой»."
              : "Быстрые периоды включают сегодняшний день по Минску. Для прошлых событий выберите «Свой»."}</small>
          </> : <small className="event-trace-period-note">{be
            ? "Абярыце хуткі перыяд або ўкажыце свае даты."
            : "Выберите быстрый период или укажите свои даты."}</small>}
        </fieldset>
        <div className="event-trace-form-actions">
          <button className="primary-button" disabled={!task.trim() || !validPeriod || formBusy}>{be ? "Прасачыць" : "Проследить"}</button>
          {run?.result?.continuation?.available && !running && <button type="button" className="secondary-button" disabled={formBusy}
            onClick={() => void resumeRun()}>{be ? "Працягнуць праверку" : "Продолжить проверку"}</button>}
          {run && !running && <button type="button" className="secondary-button" disabled={formBusy}
            title={be ? "Ачысціць завершанае заданне і вынік" : "Очистить завершённую задачу и результат"} onClick={() => void clearRun()}>
            {be ? "Ачысціць" : "Очистить"}
          </button>}
        </div>
      </form>
      <div className="panel event-trace-output">
        <div className="event-trace-output-head"><h2>{be ? "Вынік" : "Результат"}</h2>{report &&
          <button className="secondary-button small-button" disabled={clearing} onClick={() => void exportDocx()}>{be ? "Захаваць DOCX" : "Сохранить DOCX"}</button>}</div>
        <p role="status" className="muted">{loading ? "Загрузка…" : running || submitting ?
          (run ? `${labels[run.stage]}…` : `${labels.search}…`) : run?.status === "failed" ?
          (be ? "Пошук перарваўся." : "Поиск прервался.") : run?.status === "partial" ?
          (be ? "Частковы вынік" : "Частичный результат") : !run ?
          (be ? "Тут з’явяцца крыніцы і храналогія." : "Здесь появятся источники и хронология.") : ""}</p>
        {[...new Set(warnings)].map((warning) => <p className="muted" key={warning}>{warning}</p>)}
        {report ? <article className="event-editorial-report">
          <h3 className="event-report-title">{report.title}</h3>
          <dl className="event-report-meta">{report.metadata.map(([label, value]) =>
            <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
          {report.sections.map((section) => <section className="event-report-section" key={section.heading}>
            <h4>{section.heading}</h4>
            {section.paragraphs.map((paragraph, index) => <p key={index}>{parts(paragraph)}</p>)}
            {section.table && <div className="event-report-table-wrap">
              <table aria-label={section.heading}>
                <colgroup>{section.table.widths.map((width, index) => <col key={index} style={{ width: width + "%" }} />)}</colgroup>
                <thead><tr>{section.table.headers.map((header) => <th key={header} scope="col">{header}</th>)}</tr></thead>
                <tbody>{section.table.rows.map((row, number) => <tr key={number}>
                  {row.map((cell, index) => <td key={index}>{parts(cell)}</td>)}
                </tr>)}</tbody>
              </table>
            </div>}
          </section>)}
        </article> : result && !running && <p>{be ? "Публікацыі за гэты перыяд не знойдзеныя." : "Публикации за этот период не найдены."}</p>}
      </div>
    </div>
  </section>;
}
