export type CompressionMode = "auto" | "light" | "standard" | "maximum" | "extract";

function normalize(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

function paragraphs(value: string) {
  return value.replace(/\r\n?/g, "\n").split(/\n+/)
    .map((paragraph) => paragraph.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);
}

function paragraphSentences(paragraph: string) {
  return (paragraph.match(/[^.!?…]+(?:[.!?…]+(?:[»”\"])?|$)/g) ?? [paragraph])
    .map((part) => part.replace(/[ \t]+/g, " ").trim()).filter((part) => part.length >= 8);
}

export function splitEditorialSentences(value: string) {
  const text = normalize(value);
  if (!text) return [];
  return (text.match(/[^.!?…]+(?:[.!?…]+(?:[»”\"])?|$)/g) ?? [text])
    .map((part) => normalize(part))
    .filter((part) => part.length >= 8);
}

export function effectiveCompressionMode(_text: string, mode: CompressionMode): Exclude<CompressionMode, "auto"> {
  // "light" is the L-Monitor Exact minimum mode (20–30%).
  // SEP keeps accepting it for backward compatibility with the AI service; Auto never selects it.
  return mode === "auto" ? "standard" : mode;
}

function sentenceScore(sentence: string, index: number, total: number) {
  const value = sentence.toLocaleLowerCase("ru-RU");
  let score = 0;
  if (index === 0) score += 5;
  if (index === total - 1) score += 1;
  if (/\d/.test(sentence)) score += 3;
  if (/[«“\"][^»”\"]{8,}[»”\"]/.test(sentence)) score += 3;
  if (/(жалоб|жалу|проблем|возму|не хватает|нет |отсутств|опасн|аварийн|разруш|очеред|цена|зарплат|дорог|мусор|вод|свет|транспорт|поликлиник|школ|жкх)/i.test(value)) score += 3;
  if (/(ответ|сообщил|заявил|прокоммент|власти|исполком|министер|ведомств|прокуратур|служб|обещал|пообещал|реакц)/i.test(value)) score += 3;
  if (/(жител|горожан|читател|родител|водител|работник|пациент|пассажир)/i.test(value)) score += 1.5;
  if (sentence.length >= 70 && sentence.length <= 360) score += 1;
  if (/(напомним|ранее мы писали|читайте также|подробнее|фото:|источник:|подписывайтесь|наш канал|реклама)/i.test(value)) score -= 6;
  if (sentence.length < 35) score -= 1;
  return score;
}

function protectedSentence(sentence: string) {
  // Exact must not delete a sentence merely because it is long: numbers, dates,
  // direct quotations and likely proper names are factual anchors.
  if (/\d/.test(sentence)) return true;
  if (/[«“"][^»”"]{8,}[»”"]/.test(sentence)) return true;
  if (/(?:^|\s)[А-ЯЁІЎA-Z][а-яёіўa-z'’\-]{2,}\s+[А-ЯЁІЎA-Z][а-яёіўa-z'’\-]{2,}/u.test(sentence)) return true;
  return false;
}

export function exactCompress(text: string, mode: CompressionMode = "auto") {
  return exactCompressInternal(text, mode, "sep");
}

export function compressionReduction(source: string, result: string) {
  const a = normalize(source).length;
  const b = normalize(result).length;
  return a ? Math.max(0, Math.round((1 - b / a) * 1000) / 10) : 0;
}

export function compressionRange(mode: Exclude<CompressionMode, "auto">, profile: "sep" | "l" = "sep") {
  if (profile === "l") {
    if (mode === "maximum") return { min: 50, max: 70 };
    if (mode === "extract") return { min: 70, max: 90 };
    if (mode === "light") return { min: 20, max: 30 };
    return { min: 30, max: 50 };
  }
  if (mode === "light") return { min: 3, max: 14 };
  if (mode === "maximum") return { min: 40, max: 60 };
  if (mode === "extract") return { min: 60, max: 80 };
  return { min: 18, max: 42 };
}

export function exactCompressForProfile(text: string, mode: CompressionMode = "auto", profile: "sep" | "l" = "sep", protectFacts = false) {
  return exactCompressInternal(text, mode, profile, protectFacts);
}

function exactCompressInternal(text: string, mode: CompressionMode, profile: "sep" | "l", protectFacts = false) {
  // Exact is local and extractive: only whole original sentences are removed.
  // Paragraph boundaries stay in place; no model, network or limit counter is used.
  const originalParagraphs = paragraphs(text);
  const source = normalize(text);
  const effective = effectiveCompressionMode(source, mode);
  const sentences = originalParagraphs.flatMap((paragraph, paragraphIndex) =>
    paragraphSentences(paragraph).map((sentence, index) => ({ sentence, paragraphIndex, index, globalIndex: 0 })));
  sentences.forEach((item, globalIndex) => { item.globalIndex = globalIndex; });
  if (!source || sentences.length <= 3) return { text: originalParagraphs.join("\n\n") || source, reductionPct: 0, mode: effective };
  const targetRatio = profile === "l"
    ? (effective === "light" ? 0.75 : effective === "standard" ? 0.60 : effective === "maximum" ? 0.40 : 0.20)
    : (effective === "light" ? 0.93 : effective === "standard" ? 0.72 : effective === "maximum" ? 0.50 : 0.30);
  const minimumRatio = profile === "l"
    ? (effective === "light" ? 0.70 : effective === "standard" ? 0.50 : effective === "maximum" ? 0.30 : 0.10)
    : (effective === "light" ? 0.86 : effective === "standard" ? 0.60 : effective === "maximum" ? 0.40 : 0.20);
  const selected = new Set(sentences.map((_, index) => index));
  const render = () => {
    const byParagraph = new Map<number, string[]>();
    sentences.forEach((item, index) => {
      if (!selected.has(index)) return;
      const lines = byParagraph.get(item.paragraphIndex) ?? [];
      lines.push(item.sentence); byParagraph.set(item.paragraphIndex, lines);
    });
    return [...byParagraph.entries()].sort(([a], [b]) => a - b)
      .map(([, lines]) => lines.join(" ")).join("\n\n");
  };
  const removable = sentences
    .map((item, index) => ({ ...item, index, score: sentenceScore(item.sentence, item.globalIndex, sentences.length) }))
    .filter((item) => item.globalIndex !== 0 && (!protectFacts || !protectedSentence(item.sentence)))
    .sort((a, b) => a.score - b.score || b.globalIndex - a.globalIndex);
  const minimumSentences = effective === "extract" ? 1 : effective === "maximum" ? 2 : 3;
  for (const item of removable) {
    if (selected.size <= minimumSentences) break;
    if (normalize(render()).length <= source.length * targetRatio) break;
    selected.delete(item.index);
    if (normalize(render()).length < source.length * minimumRatio) selected.add(item.index);
  }
  const result = render();
  const reductionPct = compressionReduction(text, result);
  return { text: result || originalParagraphs.join("\n\n") || source, reductionPct, mode: effective };
}
