// Pure shared rules: the desktop report also applies them to previously saved runs.
const filler = new Set((
  "найди поиск отыщи проследи восстанови проверь сравни когда какой какие первый первые ранний ранние " +
  "публикация публикации публикаций сообщение сообщения сообщений официальный официальное официальные " +
  "предупреждение местный местных издания изданий агентств первоисточник распространение области область " +
  "года годов утром сведения материал источник история истории освещение освещали пожалуйста мчс интервью " +
  "возможной возможном возможного сильное сильный сильном последствия последствиях причина причины " +
  "find trace search report reports reporting article articles original publication publications " +
  "first early earliest official statement warning sources source media news story"
).split(" "));
const genericNames = new Set([...filler, ...(
  "опубликована опубликован стенограмма разговор разговора президент сша сми россия россии украина украине " +
  "transcript conversation president"
).split(" ")]);

function words(value: string) {
  return value.normalize("NFC").toLowerCase().match(/\p{L}{3,}/gu) || [];
}

export function topicStems(value: string) {
  return [...new Set(words(value.replace(/https?:\/\/\S+|\b\d{1,2}\s+\p{L}{3,12}\s+\d{4}\b/gu, ""))
    .filter(word => !filler.has(word) && !word.startsWith("предупре")).map(word =>
      /^(?:шквал|непогод|ураган|гроз[аыеуо]|шторм)/u.test(word) ? "непогод"
        : /^(?:польш|польск|poland|polish)/u.test(word) ? "польш" : word.slice(0, 5)))];
}

const locations = [
  /москв|москва|маскв|moscow/iu, /камчатк|kamchatka/iu, /брасла[вў]|brasla[vu]/iu, /гомел|homel|gomel/iu,
  /петербург|пецярбург|petersburg/iu, /минск|мінск|minsk/iu, /гродн|hrodna|grodno/iu,
  /киев|київ|k[iy]iv/iu, /варшав|warszaw|warsaw/iu, /париж|paris/iu,
];

export function conflictsWithPlace(title: string, task: string) {
  const required = locations.filter(place => place.test(task));
  return required.length > 0 && !required.some(place => place.test(title)) && locations.some(place => place.test(title));
}

// A conservative cross-script comparison for proper names, never a source of facts.
const letters: Record<string, string> = {
  а:"a",б:"b",в:"v",г:"g",ґ:"g",д:"d",е:"e",ё:"e",ж:"zh",з:"z",и:"i",і:"i",й:"i",к:"k",л:"l",м:"m",
  н:"n",о:"o",п:"p",р:"r",с:"s",т:"t",у:"u",ў:"u",ф:"f",х:"h",ц:"ts",ч:"ch",ш:"sh",щ:"sh",ы:"y",э:"e",ю:"yu",я:"ya",ь:"",ъ:"",
};
function latinName(word: string) {
  return words(word).join("").replace(/[а-яёіўґ]/gu, letter => letters[letter] ?? letter)
    .normalize("NFKD").replace(/\p{M}/gu, "");
}

// Discovery hint only. A handle can resemble an author's surname without proving authorship.
export function matchesChannelName(name: string, handle: string, title: string) {
  const surname = latinName(words(name).at(-1) || "");
  return surname.length >= 4 && (latinName(handle).includes(surname) || latinName(title).includes(surname));
}

export function channelSearchTerm(topic: string) {
  const names = [...topic.matchAll(/\p{Lu}[\p{Ll}\p{M}]{2,}/gu)].filter(m => !genericNames.has(m[0].toLowerCase()));
  return (names.find(m => m.index !== 0) || names[0])?.[0] || null;
}

function nameKey(word: string) {
  const latin = latinName(word)
    .replace(/^eu(?=[^aeiouy])/, "ev").replace(/th/g, "t").replace(/c/g, "k");
  const consonants = latin.replace(/[aeiouy]/g, "");
  return consonants.length >= 2 ? consonants.slice(0, 3) : latin;
}

function namedGroups(task: string) {
  return [...task.matchAll(/\p{Lu}[\p{Ll}\p{M}]{2,}(?:\s+\p{Lu}[\p{Ll}\p{M}]{2,})*/gu)]
    .map(match => words(match[0]).filter(word => !genericNames.has(word)))
    .filter(group => group.length).map(group => group.map(nameKey));
}

// Use spellings seen in search results only to build a query; the publisher's page
// must still pass matchesEvent. A surname given as part of a full name in a source
// takes precedence over a different machine-transliterated headline spelling.
export function internationalNames(task: string, titles: string[]) {
  const scores = new Map<string, number>();
  for (const title of titles.slice(0, 24)) {
    const inText = new Map<string, number>();
    for (const match of title.slice(0, 900).matchAll(/(?<!\p{L})\p{Lu}[\p{Ll}\p{M}’'-]{2,}/gu)) {
      const name = match[0]; if (!/^\p{Script=Latin}/u.test(name)) continue;
      const full = /\p{Lu}[\p{Ll}\p{M}’'-]{2,}\s+$/u.test(title.slice(Math.max(0, match.index - 45), match.index));
      inText.set(name, Math.max(inText.get(name) || 0, full ? 4 : 1));
    }
    for (const [name, weight] of inText) scores.set(name, (scores.get(name) || 0) + weight);
  }
  const ordered = [...scores].sort((a,b) => b[1] - a[1]).map(([name]) => name);
  const names = new Set<string>();
  for (const group of namedGroups(task)) {
    const name = ordered.find(word => group.includes(nameKey(word)));
    if (name) names.add(name);
  }
  return names.size >= 2 ? [...names].slice(0, 3) : [];
}

// A translated discovery query may share names but no lexical stems with its seed.
export function translatedAnchors(query: string, task: string) {
  if (/\p{Script=Cyrillic}/u.test(query) === /\p{Script=Cyrillic}/u.test(task)) return false;
  const found = new Set(words(query).map(nameKey));
  const anchors = new Set(namedGroups(task).map(group => group.find(key => found.has(key))).filter(Boolean));
  return anchors.size >= 2 && !conflictsWithPlace(query, task);
}

export function matchesEvent(title: string, excerpt: string, task: string, variants: string[] = [], options: { ignorePlace?: boolean; predecessor?: boolean } = {}) {
  const required = locations.filter(place => place.test(task));
  const leadText = excerpt.slice(0, options.predecessor ? 2300 : 550);
  if (!options.ignorePlace && required.length && !required.some(place => place.test(title)) &&
      (conflictsWithPlace(title, task) || !required.some(place => place.test(leadText)))) return false;
  // A broad generated query must not replace the participants of the actual task.
  const names = namedGroups(task);
  const foundNames = new Set(words(title + " " + leadText).map(nameKey));
  if (names.length && names.filter(group => group.some(name => foundNames.has(name))).length < Math.min(2, names.length)) return false;
  const original = topicStems(task);
  if (!original.length) return false;
  const groups = [original, ...variants.map(topicStems)].filter(terms => terms.length >= 2);
  const heading = new Set(topicStems(title));
  const lead = new Set(topicStems(leadText));
  return groups.some(terms => {
    const headings = terms.filter(word => heading.has(word)).length;
    return (headings > 0 && terms.filter(word => heading.has(word) || lead.has(word)).length >= 2)
      || (headings === 0 && terms.filter(word => lead.has(word)).length >= 3)
      || (options.predecessor === true && terms.length === 2 && terms.every(word => lead.has(word)));
  });
}

export type EvidenceEntry = {
  id: string; url: string; title: string; excerpt: string; publisher: string;
  text?: string;
  access: "readable" | "lead" | "metadata"; published: string | null; outsideWindow: boolean;
  citations: Array<{ sourceId: string; evidence: string }>;
};
export type ReportedClaim = { sourceId: string; excerpt: string; status: "source_statement" };

function sourceUrl(value: string) {
  try {
    const url = new URL(value.replace(/[),.;!?]+$/u, ""));
    url.hostname = url.hostname.replace(/^www\./, "");
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$|mc_[ce]id$)/i.test(key)) url.searchParams.delete(key);
    return url.href.replace(/\/$/, "");
  } catch { return value; }
}

export function safeEntries<T extends EvidenceEntry>(entries: T[], task: string) {
  const seedUrls = task.match(/https?:\/\/[^\s<>"«»]+/giu) ?? [];
  const cleanTask = task.replace(/https?:\/\/[^\s<>"«»]+/giu, "").trim();
  const supplied = entries.find(entry => seedUrls.some(url => sourceUrl(url) === sourceUrl(entry.url)));
  const topic = cleanTask || (supplied?.access !== "metadata" ? supplied?.title : "") || "";
  const accepted = new Set(entries.filter(entry => entry.access !== "metadata" &&
    (entry === supplied || matchesEvent(entry.title, entry.excerpt, topic))).map(entry => entry.id));
  // Keep directly attributed predecessors even when their heading is only "Briefing".
  for (let pass = 0; pass < entries.length; pass++) {
    let changed = false;
    for (const entry of entries) if (accepted.has(entry.id)) for (const citation of entry.citations) {
      if (citation.evidence && entries.some(source => source.id === citation.sourceId) && !accepted.has(citation.sourceId)) {
        accepted.add(citation.sourceId); changed = true;
      }
    }
    if (!changed) break;
  }
  return entries.filter(entry => accepted.has(entry.id));
}

export function sourceStatements(value: unknown, entries: EvidenceEntry[]): ReportedClaim[] {
  if (!Array.isArray(value)) return [];
  const used = new Set<string>();
  return value.flatMap(item => {
    if (!item || typeof item !== "object" || (item.status !== "source_statement" && !["statement", "detail"].includes(item.kind))) return [];
    const source = entries.find(entry => entry.id === item.sourceId);
    const excerpt = typeof item.excerpt === "string" ? item.excerpt.replace(/\s+/gu, " ").trim() : "";
    if (!source || source.outsideWindow || source.access === "metadata" || excerpt.length < 35 || excerpt.length > 190 ||
        !(source.text || source.excerpt).replace(/\s+/gu, " ").includes(excerpt) || used.has(source.id + excerpt)) return [];
    used.add(source.id + excerpt);
    return [{ sourceId: source.id, excerpt, status: "source_statement" as const }];
  }).slice(0, 6);
}

export function attributedSummary(claims: ReportedClaim[], entries: EvidenceEntry[], locale: "ru" | "be") {
  const claim = claims[0];
  const source = claim && entries.find(entry => entry.id === claim.sourceId);
  if (!source) return null;
  return locale === "be"
    ? `${source.publisher} паведамляе: «${claim.excerpt}». Незалежнае пацвярджэнне гэтага сцвярджэння ў гэтым запуску не ўстаноўлена.`
    : `${source.publisher} сообщает: «${claim.excerpt}». Независимое подтверждение этого утверждения в данном запуске не установлено.`;
}
