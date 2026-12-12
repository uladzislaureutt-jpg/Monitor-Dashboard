import type { EventEntry, EventRun } from "./eventTrace";
import { attributedSummary, safeEntries, sourceStatements } from "../backend/supabase/functions/event-trace/safety.ts";

type Locale = "ru" | "be";
export type ReportPart = { text: string; url?: string };
export type ReportTable = { headers: string[]; widths: number[]; rows: ReportPart[][][] };
export type ReportSection = { heading: string; paragraphs: ReportPart[][]; table?: ReportTable };
export type EventReport = { title: string; metadata: Array<[string, string]>; sections: ReportSection[] };

function dateLabel(value: string | null | undefined, locale: Locale, dayOnly = false) {
  if (!value) return locale === "be" ? "Дата не пацверджаная" : "Дата не подтверждена";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value.split("-").reverse().join(".");
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) return locale === "be" ? "Дата не пацверджаная" : "Дата не подтверждена";
  return new Intl.DateTimeFormat(locale === "be" ? "be-BY" : "ru-RU", {
    timeZone: "Europe/Minsk", dateStyle: "short", ...(dayOnly ? {} : { timeStyle: "short" }),
  }).format(time);
}

export function makeEventReport(run: EventRun, locale: Locale): EventReport {
  const tr = (ru: string, be: string) => locale === "be" ? be : ru;
  const result = run.result;
  const entries = result?.evidenceVersion === 2 ? result.entries : safeEntries(result?.entries ?? [], run.task);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const earliest = entries.find(entry => entry.access !== "metadata" && entry.published && !entry.outsideWindow);
  const official = entries.find((entry) => entry.originKind === "official" && entry.access !== "metadata" && !entry.outsideWindow && entry.published);
  const cited = new Set(result?.citedSourceIds);
  const scoped = entries.filter((entry) => !entry.outsideWindow);
  const evidence = (result?.observations ?? []).filter(item => byId.has(item.sourceId));
  const claims = sourceStatements(result?.reportedClaims ?? evidence, entries);
  const provenance = result?.provenance;
  const edges = provenance?.edges ?? entries.flatMap(entry => entry.citations.map(citation => ({
    fromId: entry.id, toId: citation.sourceId, basis: "attribution" as const, evidence: citation.evidence,
    identityEvidence: undefined as string | undefined, targetPublishedLater: undefined as boolean | undefined,
  })));
  const text = (value: string): ReportPart => ({ text: value });
  const link = (entry: EventEntry, label = entry.publisher): ReportPart => ({ text: label, url: entry.url });
  const sourceList = (ids: string[]) => ids.flatMap((id) => {
    const entry = byId.get(id);
    return entry ? [text(" · "), link(entry)] : [];
  });
  const regions = new Intl.DisplayNames([locale === "be" ? "be" : "ru"], { type: "region" });
  const country = (code: string) => regions.of(code) || code;
  const describe = (entry: EventEntry): string => [
    entry.originKind === "official" ? tr("Официальное сообщение", "Афіцыйнае паведамленне")
      : entry.publicationKind === "blog" ? tr("Публикация в блоге", "Публікацыя ў блогу")
      : entry.publicationKind === "social" ? tr("Социальная публикация", "Сацыяльная публікацыя")
      : entry.publicationKind === "document" ? tr("Документ", "Дакумент")
      : entry.citations.length ? tr("Публикация со ссылкой", "Публікацыя са спасылкай")
      : tr("Публикация источника", "Публікацыя крыніцы"),
    cited.has(entry.id) ? tr("На материал ссылаются", "На матэрыял спасылаюцца") : "",
    entry.outsideWindow ? tr("Вне периода", "Па-за перыядам") : "",
  ].filter(Boolean).join(" · ");
  const access = (entry: EventEntry) => entry.access === "readable" ? tr("Текст доступен", "Тэкст даступны")
    : entry.access === "lead" ? tr("Заголовок и лид", "Загаловак і лід") : tr("Только метаданные", "Толькі метаданыя");
  const named = (entry: EventEntry) => entry.namedSources?.length
    ? [text(" · " + tr("Названный источник", "Названая крыніца") + " — " + entry.namedSources.join(", "))] : [];
  const range = run.options.from || run.options.through
    ? run.options.from === run.options.through ? dateLabel(run.options.from, locale)
      : `${run.options.from ? dateLabel(run.options.from, locale) : "…"} — ${run.options.through ? dateLabel(run.options.through, locale) : "…"}`
    : tr("По условиям запроса", "Паводле ўмоў запыту");
  const date = (value?: string | null) => dateLabel(value, locale);
  const accessProof = (entry: EventEntry): ReportPart[] => entry.accessProof ? [
    text(" · "), { text: entry.accessProof.method === "archive" ? tr("Архивная копия", "Архіўная копія")
      : entry.accessProof.method === "apify" ? tr("Telegram через сборщик", "Telegram праз зборшчык") : tr("Резервное чтение", "Рэзервовае чытанне"), url: entry.accessProof.url },
    ...(entry.accessProof.capturedAt ? [text(" · " + tr("Копия сохранена: ", "Копія захаваная: ") + date(entry.accessProof.capturedAt) + tr("; это не дата публикации", "; гэта не дата публікацыі"))] : []),
  ] : [];
  const makeEvidence = (p: typeof evidence[number]): ReportPart[] => [
    text("«" + p.excerpt + "»"), ...sourceList([p.sourceId]),
  ];
  const summary: ReportPart[][] = [];
  if (earliest) {
    summary.push([text(tr("Самая ранняя найденная публикация в проверенном корпусе", "Самая ранняя знойдзеная публікацыя ў правераным корпусе") + " — "),
      link(earliest), text(" · " + date(earliest.published))]);
    if (scoped.some((entry) => entry.id !== earliest.id && entry.published &&
        (entry.published.length === 10 || earliest.published?.length === 10) &&
        dateLabel(entry.published, locale, true) === dateLabel(earliest.published, locale, true))) {
      summary.push([text(tr("У части публикаций за этот день известно только число. Их порядок внутри дня не установлен.",
        "Для часткі публікацый за гэты дзень вядомая толькі дата. Іх парадак цягам дня не ўстаноўлены."))]);
    }
  }
  if (official) summary.push([text(tr("Самое раннее найденное официальное сообщение", "Самае ранняе знойдзенае афіцыйнае паведамленне") + " — "),
    link(official), text(" · " + date(official.published))]);
  const safeSummary = attributedSummary(claims, entries, locale);
  if (safeSummary) summary.push([text(safeSummary), ...sourceList([claims[0].sourceId])]);
  if (entries.length && !edges.length) summary.push([text(tr(
    "Цепочка происхождения сообщения не установлена. Самая ранняя найденная публикация не определяет автора исходных сведений.",
    "Ланцуг паходжання паведамлення не ўстаноўлены. Самая ранняя знойдзеная публікацыя не вызначае аўтара зыходных звестак."))]);
  if (provenance && edges.length) summary.push([text(tr(
    `В проверенном корпусе найдены ссылки и сопоставления публикаций: ${edges.length}. Неразрешённые звенья: ${provenance.unresolved.length}. Наличие связи не удостоверяет содержание сообщения.`,
    `У правераным корпусе знойдзеныя спасылкі і супастаўленні публікацый: ${edges.length}. Нявырашаныя звёны: ${provenance.unresolved.length}. Наяўнасць сувязі не засведчвае змест паведамлення.`))]);
  if (!summary.length) summary.push([text(tr("Датированный первоисточник пока не установлен.", "Датаваная першакрыніца пакуль не ўстаноўлена."))]);

  const dates = (entry: EventEntry): ReportPart[] => [
    text(date(entry.published)),
    ...(entry.updated && entry.updated !== entry.published ? [text(" · " + tr("Обновлено", "Абноўлена") + " " + date(entry.updated))] : []),
  ];
  const groups = new Map<string, EventEntry[]>();
  for (const entry of scoped) {
    if (entry.access === "metadata" || !entry.country || !/^[A-Z]{2}$/.test(entry.country)) continue;
    groups.set(entry.country, [...(groups.get(entry.country) || []), entry]);
  }
  const unavailable = entries.filter((entry) => entry.access === "metadata").length;
  const undated = entries.filter((entry) => !entry.published).length;
  const direct = entries.filter((entry) => entry.citations.length);
  const selected = new Map(claims.map(p => [p.sourceId, p.excerpt]));
  const verified: ReportPart[][] = scoped.filter(entry => entry.access !== "metadata").slice(0, 8).map(entry => [
    text(tr("Подтверждён факт публикации: ", "Пацверджаны факт публікацыі: ")), link(entry, entry.title),
    text(" · " + access(entry) + (entry.published ? " · " + date(entry.published) : "")),
    ...(entry.feedUrl ? [{ text: tr(" · Публичная лента издателя", " · Публічная стужка выдаўца"), url: entry.feedUrl }] : []),
    ...accessProof(entry),
  ]);
  if (!verified.length) verified.push([text(tr("Доступных материалов недостаточно, чтобы подтвердить детали.", "Даступных матэрыялаў недастаткова, каб пацвердзіць дэталі."))]);
  const openChecks: ReportPart[][] = claims.map(p => [
    text(tr("Утверждение источника; независимая проверка не установлена. ", "Сцвярджэнне крыніцы; незалежная праверка не ўстаноўлена. ")),
    text("«" + p.excerpt + "»"), ...sourceList([p.sourceId]),
  ]);
  openChecks.push(...evidence.filter(p => p.kind === "disputed").map(p => [
    text(tr("Оговорка или оспаривание в источнике: ", "Агаворка або аспрэчванне ў крыніцы: ")), ...makeEvidence(p),
  ]));
  const unresolvedReasons = {
    unvisited: tr("проверка источника не завершена", "праверка крыніцы не завершаная"),
    unavailable: tr("содержание источника недоступно", "змест крыніцы недаступны"),
    unsupported: tr("документ или изображение сохранены ссылкой; содержание не прочитано", "дакумент або выява захаваныя спасылкай; змест не прачытаны"),
    not_found: tr("соответствующая публикация названного источника не установлена", "адпаведная публікацыя названай крыніцы не ўстаноўленая"),
    unnamed: tr("источник описан без достаточных реквизитов для установления публикации", "крыніца апісаная без дастатковых рэквізітаў для вызначэння публікацыі"),
    ambiguous: tr("найдено несколько подходящих публикаций; точная не установлена", "знойдзена некалькі прыдатных публікацый; дакладная не ўстаноўленая"),
    candidate_only: tr("автор или издатель совпадает, но точная исходная публикация не доказана", "аўтар або выдавец супадае, але дакладная зыходная публікацыя не даказаная"),
    unrelated: tr("проверенная страница не относится к этому событию", "правераная старонка не адносіцца да гэтай падзеі"),
    budget: tr("проверка остановлена по бюджету времени, страниц или запросов", "праверка спыненая паводле бюджэту часу, старонак або запытаў"),
    cycle: tr("взаимные ссылки не устанавливают начало цепочки", "узаемныя спасылкі не вызначаюць пачатак ланцуга"),
  };
  for (const source of provenance?.unresolved ?? []) {
    const from = byId.get(source.fromId);
    if (!from) continue;
    openChecks.push([link(from), text(" — " + (source.name || source.url || tr("предшественник", "папярэднік")) + ": " + unresolvedReasons[source.reason]),
      ...(source.url ? [{ text: tr(" · Открыть ссылку", " · Адкрыць спасылку"), url: source.url }] : []),
      text(" · «" + source.evidence + "»")]);
  }
  if (unavailable || undated) openChecks.push([text(tr(
    `Доступны только метаданные для ${unavailable} публикаций. Дата не подтверждена у ${undated}.`,
    `Даступныя толькі метаданыя для ${unavailable} публікацый. Дата не пацверджаная ў ${undated}.`))]);
  for (const entry of entries.filter(entry => entry.edited && !entry.updated)) openChecks.push([link(entry),
    text(tr(" · Telegram отмечает редактирование; точное время и предыдущая редакция не получены.", " · Telegram пазначае рэдагаванне; дакладны час і папярэдняя рэдакцыя не атрыманыя."))]);
  const failures = scoped.filter((entry) => entry.issue).slice(0, 5);
  for (const entry of failures) {
    const reason = entry.issue === "redirect_home" ? tr("ссылка ведёт на главную", "спасылка вядзе на галоўную")
      : entry.issue === "timeout" ? tr("истекло время загрузки", "скончыўся час загрузкі")
      : entry.issue === "unsupported" ? tr("содержание документа не прочитано", "змест дакумента не прачытаны")
      : tr("страница недоступна", "старонка недаступная");
    openChecks.push([link(entry, entry.title), text(" · " + reason)]);
  }
  if (!openChecks.length) openChecks.push([text(tr("В проверенных материалах явные расхождения не выделены.", "У правераных матэрыялах яўныя разыходжанні не вылучаныя."))]);
  const conclusions: ReportPart[][] = [];
  if (earliest) conclusions.push([text(tr("Для хронологии отправная точка — ", "Для храналогіі зыходны пункт — ")), link(earliest, earliest.title), text(".")]);
  if (official && official.id !== earliest?.id) conclusions.push([text(tr("Для официальной позиции — ", "Для афіцыйнай пазіцыі — ")), link(official, official.title), text(".")]);
  if (direct.length) {
    const referenced = entries.filter((entry) => cited.has(entry.id)).slice(0, 4);
    conclusions.push([text(tr("По прямым ссылкам установлена цепочка с участием ", "Паводле прамых спасылак вызначаны ланцуг з удзелам ")),
      ...referenced.flatMap((entry, i) => [...(i ? [text(", ")] : []), link(entry)]), text(".")]);
  }
  const basisLabel = (basis: "attribution" | "link" | "named") => basis === "attribution"
    ? tr("Явная атрибуция", "Яўная атрыбуцыя") : basis === "named"
      ? tr("Сопоставление названного источника", "Супастаўленне названай крыніцы")
      : tr("Ссылка в тексте; заимствование не доказано", "Спасылка ў тэксце; запазычанне не даказанае");
  const edgeParts = (edge: typeof edges[number]): ReportPart[] => {
    const target = byId.get(edge.toId);
    if (!target) return [];
    return [text(basisLabel(edge.basis) + ": "), link(target), text(" — «" + edge.evidence + "»"),
      ...(edge.identityEvidence ? [text(" · " + tr("Автор или издатель", "Аўтар або выдавец") + ": " + edge.identityEvidence)] : []),
      ...(edge.targetPublishedLater ? [text(" · " + tr("Источник датирован позднее ссылающейся публикации; время появления ссылки не установлено.",
        "Крыніца датаваная пазней за публікацыю, якая спасылаецца; час з'яўлення спасылкі не ўстаноўлены."))] : [])];
  };
  if (provenance) {
    for (const edge of edges.slice(0, 12)) {
      const from = byId.get(edge.fromId);
      if (from) conclusions.push([link(from), text(" — "), ...edgeParts(edge)]);
    }
    const terminal = provenance.terminalIds.map(id => byId.get(id)).filter((entry): entry is EventEntry => Boolean(entry));
    if (terminal.length) conclusions.push([text(tr("Последние прочитанные узлы найденных связей: ", "Апошнія прачытаныя вузлы знойдзеных сувязяў: ")),
      ...terminal.flatMap((entry, index) => [...(index ? [text(", ")] : []), link(entry)]),
      text(tr(". Отсутствие дальнейшей атрибуции не устанавливает автора исходных сведений.", ". Адсутнасць далейшай атрыбуцыі не вызначае аўтара зыходных звестак."))]);
  }
  if (!conclusions.length) conclusions.push([text(tr("Первоисточник и цепочка распространения требуют проверки.", "Першакрыніца і ланцуг распаўсюджання патрабуюць праверкі."))]);
  return {
    title: run.task,
    metadata: [[tr("Период мониторинга", "Перыяд маніторынгу"), range],
      [tr("Контрольный момент", "Кантрольны момант"), date(result?.checkedAt || run.updated_at || run.created_at)],
      [tr("Базовая часовая зона", "Базавы часавы пояс"), tr("Минск (UTC+3)", "Мінск (UTC+3)")]],
    sections: [
      { heading: tr("Резюме", "Рэзюмэ"), paragraphs: summary },
      { heading: tr("1. Что подтверждено", "1. Што пацверджана"), paragraphs: verified },
      { heading: tr("2. Хронология распространения", "2. Храналогія распаўсюджання"), paragraphs: [], table: {
        headers: [tr("Время", "Час"), tr("Страна и издание", "Краіна і выданне"), tr("Роль", "Роля"),
          tr("Что добавилось", "Што дадалося"), tr("Откуда сведения", "Адкуль звесткі")],
        widths: [14, 18, 16, 25, 27],
        rows: entries.map((entry) => [
          dates(entry),
          [...(entry.country && /^[A-Z]{2}$/.test(entry.country) ? [text(country(entry.country) + " · ")] : []), link(entry)],
          [text(describe(entry))],
          [link(entry, entry.title), ...(selected.has(entry.id) ? [text(" · " + tr("Источник утверждает: ", "Крыніца сцвярджае: ") + "«" + selected.get(entry.id) + "»")] : [])],
          provenance && edges.some(edge => edge.fromId === entry.id) ? edges.filter(edge => edge.fromId === entry.id)
            .flatMap((edge, index) => [...(index ? [text(" · ")] : []), ...edgeParts(edge)])
          : entry.citations.length ? entry.citations.flatMap((citation, index) => {
            const source = byId.get(citation.sourceId);
            return source ? [...(index ? [text(" · ")] : []), link(source), text(" — «" + citation.evidence + "»")] : [];
          }) : [text(entry.originKind === "official" ? tr("Канал ведомства или официальный сайт", "Канал ведамства або афіцыйны сайт")
            : tr("Прямая атрибуция не установлена", "Прамая атрыбуцыя не ўстаноўленая")), ...named(entry)],
        ]),
      } },
      { heading: tr("3. География освещения", "3. Геаграфія асвятлення"), paragraphs: groups.size ?
        Array.from(groups).map(([code, list]) => [text(country(code) + " — "), ...list.slice(0, 5).flatMap((entry, i) =>
          [...(i ? [text(", ")] : []), link(entry), ...(entry.citations.length ? [text(" (" + tr("со ссылкой", "са спасылкай") + ")")] : [])])])
        : [[text(tr("Страны доступных источников пока не определены.", "Краіны даступных крыніц пакуль не вызначаныя."))]] },
      { heading: tr("4. Изменения и спорные версии", "4. Змены і спрэчныя версіі"), paragraphs: openChecks },
      { heading: tr("5. Выводы", "5. Высновы"), paragraphs: conclusions },
      { heading: tr("Приложение. Реестр источников", "Дадатак. Рэестр крыніц"), paragraphs: [], table: {
        headers: [tr("Издание", "Выданне"), tr("Публикация", "Публікацыя"), tr("Дата и время", "Дата і час"), tr("Примечание", "Заўвага")],
        widths: [17, 37, 18, 28],
        rows: entries.map((entry) => [[link(entry)], [link(entry, entry.title)], dates(entry),
          [text([describe(entry), access(entry), entry.publicationEvidence, entry.language ? tr("Язык: ", "Мова: ") + entry.language : ""].filter(Boolean).join(" · ")),
            ...(entry.feedUrl ? [{ text: tr(" · Лента издателя", " · Стужка выдаўца"), url: entry.feedUrl }] : []), ...accessProof(entry)]]),
      } },
      ...(result?.diagnostics ? [{ heading: tr("Приложение. Проверка охвата", "Дадатак. Праверка ахопу"), paragraphs: [
        [text(tr(`Проверено страниц: ${result.checked}. Проход: ${result.diagnostics.pass}. Поисковые языки: ${result.diagnostics.languages.join(", ") || "не определены"}. Это языки запросов; страны публикаций приведены отдельно.`,
          `Праверана старонак: ${result.checked}. Праход: ${result.diagnostics.pass}. Пошукавыя мовы: ${result.diagnostics.languages.join(", ") || "не вызначаныя"}. Гэта мовы запытаў; краіны публікацый прыведзеныя асобна.`))],
        [text(tr(`Newscatcher: до ${result.diagnostics.newsCredits} кредитов. Резервных запросов чтения: ${result.diagnostics.access.filter(a => a.route !== "archive").length}; проверок архива: ${result.diagnostics.access.filter(a => a.route === "archive").length}.`,
          `Newscatcher: да ${result.diagnostics.newsCredits} крэдытаў. Рэзервовых запытаў чытання: ${result.diagnostics.access.filter(a => a.route !== "archive").length}; праверак архіва: ${result.diagnostics.access.filter(a => a.route === "archive").length}.`))],
        ...result.diagnostics.access.filter(a => a.status !== "read").map(a => [
          { text: a.url, url: a.url }, text(" · " + a.route + " · " + (a.status === "pending" ? tr("сбор ещё выполняется", "збор яшчэ выконваецца")
            : a.status === "uncertain" || a.status === "starting" ? tr("результат запроса не определён", "вынік запыту не вызначаны")
            : a.status === "absent" ? tr("доступная архивная копия не получена", "даступная архіўная копія не атрыманая") : tr("содержание не получено", "змест не атрыманы"))),
        ]),
        ...result.diagnostics.rejected.filter(item => !entries.some(entry => entry.url === item.url)).slice(0, 20).map(item => [
          { text: item.url, url: item.url }, text(" · " + (item.reason === "event_mismatch" ? tr("другое событие", "іншая падзея")
            : item.reason === "outside_window" ? tr("вне периода", "па-за перыядам") : item.reason === "place_mismatch" ? tr("другое место события", "іншае месца падзеі")
            : item.reason === "listing" ? tr("лента или подборка; отдельные публикации проверяются отдельно", "стужка або падборка; асобныя публікацыі правяраюцца асобна")
            : item.reason === "page_budget" ? tr("достигнут лимит страниц", "дасягнуты ліміт старонак") : tr("содержание недоступно", "змест недаступны"))),
        ]),
      ], table: { headers: [tr("Поиск", "Пошук"), tr("Запрос и период", "Запыт і перыяд"), tr("Получено / по анонсу", "Атрымана / паводле анонса"), tr("Результат", "Вынік")], widths: [14, 50, 16, 20],
        rows: result.diagnostics.queries.map(q => [[text(q.provider)], [text(q.query + (q.from || q.through ? ` · ${q.from || "…"} — ${q.through || "…"}` : ""))],
          [text(`${q.received} / ${q.accepted}`)], [text(q.reason === "stopped_noisy_query" ? tr("Шумная выдача: остановлено", "Шумная выдача: спынена")
            : q.reason === "refined_noisy_query" ? tr("Шумная выдача: запрос уточнён", "Шумная выдача: запыт удакладнены")
            : q.status === "ok" ? tr("Получено", "Атрымана") : q.status === "uncertain" || q.status === "started" ? tr("Результат не определён", "Вынік не вызначаны") : tr("Ошибка сервиса", "Памылка сэрвісу"))]]),
      } }] : []),
    ],
  };
}
