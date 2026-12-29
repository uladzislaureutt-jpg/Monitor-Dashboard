// Source relationships are evidence from the publication, never assertions that its content is true.
export type SourceMention = { name: string; evidence: string; searchable?: false };
export type ProvenanceEdge = {
  fromId: string; toId: string; basis: "attribution" | "link" | "named";
  evidence: string; identityEvidence?: string; targetPublishedLater?: boolean;
};
export type UnresolvedSource = {
  fromId: string; url?: string; name?: string; evidence: string;
  reason: "unvisited" | "unavailable" | "unsupported" | "not_found" | "unnamed" | "ambiguous" | "candidate_only" | "unrelated" | "budget" | "cycle";
};
export type Provenance = {
  status: "unresolved" | "partial" | "traced";
  edges: ProvenanceEdge[]; unresolved: UnresolvedSource[]; terminalIds: string[];
};

export const citationCue = /источник\s*:|крыніца\s*:|źródło\s*:|source\s*:|джерело\s*:|according to|reported by|reports?\b|first reported|citing|как сообщает|как пишет|по данным|по сообщению|со ссылкой на|сообщил|сообщила|сообщает|приводит|опубликова[лн]|як паведамляе|паводле|d[’']après|selon|a rapporté|citant|podaje|donosi|według|poinformowa[łl]|ujawni[łl]|informuje|laut\s|berichtet|seg[uú]n|secondo|за даними|як повідомляє|据.{1,60}报道|によると|(?:сво[её]м|сво[её]го)\s+(?:блог|канал|telegram)/iu;
export function isShareLink(value: string) {
  return /\/(?:share(?:r)?(?:\.php)?|intent\/(?:tweet|post))(?:\/|$)/i.test(new URL(value).pathname);
}
export function directAttribution(context: string, label: string): boolean {
  const offset = context.toLocaleLowerCase().indexOf(label.toLocaleLowerCase()); if (offset < 0) return false;
  const before = context.slice(Math.max(0, offset - 100), offset), after = context.slice(offset + label.length, offset + label.length + 80);
  return /(?:источник\s*:|крыніца\s*:|джерело\s*:|źródło\s*:|na podstawie\s*:|based on\s*:|source\s*:|according to|reported by|first reported by|citing|по данным|по сообщению|со ссылкой на|как сообщает|как пишет|як паведамляе|паводле|selon|d[’']après|według|laut|seg[uú]n|secondo|за даними|据)\s*[«“"']?\s*$/iu.test(before) ||
    /(?:приводит|сообщает|пишет|опубликовал[аи]?)\s+(?:[\p{Ll}-]+\s+){0,2}(?:портал|издание|агентство|телеканал|газета|газетой|редакция|корреспондент)\s+[«“"']?\s*$/iu.test(before) ||
    /^\s*[»”"']?\s*[,—–-]?\s*(?:сообщил[аи]?|сообщает|пишет|паведаміў|reports?\b|reported\b|revealed\b|a rapporté|berichtet|poinformowa[łl]|によると|报道)/iu.test(after) ||
    /^(?:source|источник|крыніца|сообщает|revealed|reported|published|original source)$/iu.test(label);
}
const sourcePrefix = /(?:источник|крыніца|źródło|source|джерело)\s*:\s*([^\n.!?;]{2,120})|(?:по данным|по сообщению|со ссылкой на|сообщил[аи]?|сообщает|пишет|паводле|як паведамляе|як піша|according to|reported by|first reported by|selon|d[’']après|według|podaje|laut|seg[uú]n|secondo|за даними)\s+([^\n.!?;,:]{2,150})/giu;
const beforeVerb = /([\p{Lu}\d@][\p{L}\p{M}\d@.'’\-]*(?:\s+[\p{Lu}\d][\p{L}\p{M}\d.'’\-]*){0,4})\s+(?:сообщил[аи]?|сообщает|пишет|reports?|reported|a rapporté|berichtet|poinformowa[łl])/gu;

function clean(value: string, max = 350) { return value.replace(/\s+/gu, " ").trim().slice(0, max); }
function sourceName(value: string) {
  const text = clean(value, 150).replace(/^[«“"'\s]+|[»”"'\s]+$/gu, "");
  if (/https?:\/\//i.test(text)) return null;
  // A role may precede a named reporter, agency, organisation or account.
  const identity = text.split(/\s+(?:в\s+(?:(?:сво[её]м|личном)\s+)?(?:Telegram|Телеграм)[- ]канале|on\s+(?:(?:his|her|their)\s+)?Telegram)(?=\s|[.,;:]|$)/iu)[0];
  const proper = identity.match(/[@\p{Lu}][\p{L}\p{M}\d@.'’\-]*(?:\s+[\p{Lu}][\p{L}\p{M}\d.'’\-]*){0,4}/gu);
  const role = /корреспондент|журналист|военкор|reporter|correspondent|journalist/iu.test(text);
  const name = proper?.at(role ? -1 : 0) || (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{M}]{2,60}$/u.test(text) ? text : null);
  return name && name.length >= 2 && !/^(?:Он|Она|Они|Как|Это|The|This|We|В|На|По)$/u.test(name) ? clean(name, 100) : null;
}

export function extractSourceMentions(text: string): SourceMention[] {
  const result = new Map<string, SourceMention>();
  const original = text.slice(0, 24000);
  for (const paragraph of original.split(/\n+/u).map(line => line.trim()).filter(Boolean)) {
    for (const pattern of [sourcePrefix, beforeVerb, /据([^\n。；]{2,60}?)报道/gu, /([^\n。、「」]{2,60})によると/gu]) {
      pattern.lastIndex = 0;
      for (const match of paragraph.matchAll(pattern)) {
        const begin = Math.max(0, (match.index ?? 0) - 60);
        const evidence = clean(paragraph.slice(begin, (match.index ?? 0) + match[0].length + 100));
        let remaining = clean(match[1] || match[2] || "", 150);
        for (let count = 0; count < 3; count++) {
          const name = sourceName(remaining);
          if (!name) {
            const description = clean(remaining, 100);
            if (count === 0 && description && evidence.includes(description)) result.set("unnamed:" + description.toLocaleLowerCase(),
              { name: description, evidence, searchable: false });
            break;
          }
          if (!evidence.includes(name)) break;
          result.set(name.toLocaleLowerCase(), { name, evidence });
          if (result.size >= 8) return [...result.values()];
          const tail = remaining.slice(remaining.indexOf(name) + name.length);
          const next = tail.match(/^\s+(?:и|and|et|und|oraz|y|e)\s+(.+)$/iu)?.[1];
          if (!next) break;
          remaining = next;
        }
      }
    }
  }
  return [...result.values()];
}

function identityWords(value: string) {
  return value.normalize("NFKC").toLowerCase().match(/[\p{L}\d@]{2,}/gu) || [];
}

export function sourceIdentity(mention: SourceMention, page: { publisher: string; authors?: string[]; url: string }) {
  if (mention.searchable === false) return null;
  const wanted = identityWords(mention.name);
  const identity = [page.publisher, ...(page.authors ?? [])].filter(Boolean).join("; ");
  const found = identityWords(identity);
  const last = wanted.at(-1);
  if (!last) return null;
  const stem = (value: string) => /^[а-яёіў]+$/u.test(value) ? value.replace(/[аяыиеёуюойь]+$/u, "") : value;
  const matches = (a: string, b: string) => a === b || (stem(a).length >= 3 && stem(a) === stem(b));
  // A mention in the body alone cannot identify the author or publisher of the predecessor.
  const generic = /^(?:the|le|la|les|de|du|di|der|die|das|press|news|journal|agency|газета|газеты|пресс|агентство|агентства|канал|канала)$/iu;
  const distinctive = wanted.filter(word => !generic.test(word));
  const exact = [page.publisher, ...(page.authors ?? [])].some(value => identityWords(value).join(" ") === wanted.join(" "));
  const full = distinctive.length > 0 && distinctive.every(word => found.some(other => matches(word, other)));
  const reporter = /корреспондент|журналист|военкор|reporter|correspondent|journalist/iu.test(mention.evidence) &&
    !generic.test(last) && found.some(word => matches(word, last));
  return exact || full || reporter ? clean(identity, 200) : null;
}

// The label can be just "Telegram". Only an explicit possessive byline
// immediately next to that label identifies the author of the linked post.
export function telegramByline(label: string, evidence: string) {
  if (!/^(?:telegram|телеграм)(?:[- ]канал[ае]?)?$/iu.test(label)) return null;
  const offset = evidence.indexOf(label);
  if (offset < 0 || evidence.lastIndexOf(label) !== offset) return null;
  const before = evidence.slice(0, offset);
  const match = before.match(/(?:^|[\s,«“])([\p{Lu}][\p{Ll}’'-]+(?:\s+[\p{Lu}][\p{Ll}’'-]+){0,2})\s+в\s+(?:сво[её]м|личном)\s+$/u);
  return match?.[1].replace(/^(?:Вчера|Сегодня|Ранее|Позже|Затем|Утром|Вечером)\s+/u, "") ?? null;
}

export function hasSharedPassage(first: string, second: string) {
  const a = identityWords(first), b = identityWords(second);
  if (a.length < 14 || b.length < 14) return false;
  const other = " " + b.join(" ") + " ";
  for (let index = 0; index + 14 <= a.length; index += 7) {
    const phrase = a.slice(index, index + 14).join(" ");
    if (phrase.length >= 75 && other.includes(" " + phrase + " ")) return true;
  }
  return false;
}

type GraphPage = {
  id: string; url: string; published: string | null; access: "readable" | "lead" | "metadata";
  sources: Array<{ url?: string; name?: string; evidence: string; basis: ProvenanceEdge["basis"]; identityEvidence?: string; reason?: UnresolvedSource["reason"] }>;
};

export function provenanceGraph(pages: GraphPage[], key: (url: string) => string): Provenance {
  const byUrl = new Map(pages.map(page => [key(page.url), page]));
  const edges: ProvenanceEdge[] = [], unresolved: UnresolvedSource[] = [];
  const used = new Set<string>();
  for (const from of pages) for (const source of from.sources) {
    const to = source.url ? byUrl.get(key(source.url)) : undefined;
    if (to?.id === from.id || !source.evidence) continue;
    if (to) {
      const edgeKey = from.id + ":" + to.id + ":" + source.basis;
      if (!used.has(edgeKey)) {
        used.add(edgeKey);
        edges.push({ fromId: from.id, toId: to.id, basis: source.basis, evidence: source.evidence,
          ...(source.identityEvidence ? { identityEvidence: source.identityEvidence } : {}),
          ...(from.published && to.published && from.published.length > 10 && to.published.length > 10 &&
            Date.parse(to.published) > Date.parse(from.published) ? { targetPublishedLater: true } : {}) });
      }
    }
    if (!to || to.access === "metadata" || source.reason === "candidate_only") unresolved.push({ fromId: from.id, ...(source.url ? { url: source.url } : {}),
      ...(source.name ? { name: source.name } : {}), evidence: source.evidence,
      reason: source.reason ?? (to ? "unavailable" : "unvisited") });
  }
  const reaches = (start: string, target: string, seen = new Set<string>()): boolean => {
    if (seen.has(start)) return false;
    seen.add(start);
    return edges.some(edge => edge.fromId === start && (edge.toId === target || reaches(edge.toId, target, seen)));
  };
  for (const page of pages) if (reaches(page.id, page.id)) unresolved.push({ fromId: page.id,
    evidence: edges.find(edge => edge.fromId === page.id)!.evidence, reason: "cycle" });
  const targets = new Set(edges.map(edge => edge.toId));
  const terminalIds = pages.filter(page => targets.has(page.id) && page.access !== "metadata" &&
    !edges.some(edge => edge.fromId === page.id) && !unresolved.some(source => source.fromId === page.id)).map(page => page.id);
  return { status: edges.length ? unresolved.length ? "partial" : "traced" : "unresolved", edges, unresolved, terminalIds };
}
