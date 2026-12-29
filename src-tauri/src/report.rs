use std::fs::{self, File};
use std::io::Write;
use std::path::Path;

use serde::Deserialize;
use regex::Regex;
use zip::{ZipArchive, ZipWriter};
use zip::write::SimpleFileOptions;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportExportItem {
    pub source: String,
    pub location: String,
    pub title: String,
    pub text: String,
    pub url: String,
}

fn xml_text(value: &str) -> String {
    value.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}
fn xml_attr(value: &str) -> String {
    xml_text(value).replace('"', "&quot;").replace('\'', "&apos;")
}
fn run(text: &str, bold: bool, italic: bool, size: u32, color: Option<&str>, underline: bool) -> String {
    let mut props = String::from("<w:rFonts w:ascii=\"Times New Roman\" w:hAnsi=\"Times New Roman\" w:eastAsia=\"Times New Roman\" w:cs=\"Times New Roman\"/>");
    if bold { props.push_str("<w:b/><w:bCs/>"); }
    if italic { props.push_str("<w:i/><w:iCs/>"); }
    props.push_str(&format!("<w:sz w:val=\"{size}\"/><w:szCs w:val=\"{size}\"/>"));
    if let Some(value) = color { props.push_str(&format!("<w:color w:val=\"{value}\"/>")); }
    if underline { props.push_str("<w:u w:val=\"single\"/>"); }
    format!("<w:r><w:rPr>{props}</w:rPr><w:t xml:space=\"preserve\">{}</w:t></w:r>", xml_text(text))
}
fn paragraph(runs: &str, align: &str, first_line: Option<u32>) -> String {
    let indent = first_line.map(|value| format!("<w:ind w:firstLine=\"{value}\"/>" )).unwrap_or_default();
    format!("<w:p><w:pPr><w:jc w:val=\"{align}\"/>{indent}<w:spacing w:before=\"0\" w:after=\"0\" w:line=\"240\" w:lineRule=\"auto\"/></w:pPr>{runs}</w:p>")
}
fn split_first_sentence(text: &str) -> (&str, &str) {
    let bytes = text.as_bytes();
    for (idx, ch) in text.char_indices() {
        if matches!(ch, '.' | '!' | '?' | '…') {
            let after = idx + ch.len_utf8();
            if after >= text.len() { return (text.trim(), ""); }
            if bytes.get(after).is_some_and(|b| b.is_ascii_whitespace()) {
                return (text[..after].trim(), text[after..].trim());
            }
        }
    }
    (text.trim(), "")
}
fn source_label(value: &str) -> String {
    let clean = value.trim().trim_matches(|c| c == '«' || c == '»');
    format!("«{clean}»")
}

fn sanitize_editorial_text(value: &str) -> String {
    let omission = Regex::new(r"\[\s*(?:…|\.{3})\s*\]").expect("valid omission regex");
    let spaces = Regex::new(r"[ \t]{2,}").expect("valid spaces regex");
    let cleaned = omission.replace_all(value, " ");
    let compact = spaces.replace_all(cleaned.trim(), " ");
    let mut quoted = String::with_capacity(compact.len());
    let mut opening_straight_quote = true;
    for ch in compact.chars() {
        match ch {
            // Existing Russian quotation marks are already directional.
            '«' => quoted.push('«'),
            '»' => quoted.push('»'),
            // Curly quotation marks have their own direction as well.
            '“' | '„' | '‟' => quoted.push('«'),
            '”' => quoted.push('»'),
            // Straight quotes have no direction, so pair only these.
            '"' => {
                quoted.push(if opening_straight_quote { '«' } else { '»' });
                opening_straight_quote = !opening_straight_quote;
            }
            '—' => quoted.push('–'),
            _ => quoted.push(ch),
        }
    }
    let spaced_dash = Regex::new(r"\s-\s").expect("valid spaced dash regex");
    let normalized = spaced_dash.replace_all(&quoted, " – ");
    // The exporter supplies the one final full stop after its closing quotation mark.
    normalized.trim().trim_end_matches('.').trim_end().to_string()
}


fn paragraph_l_monitor(runs: &str) -> String {
    format!("<w:p><w:pPr><w:jc w:val=\"both\"/><w:ind w:firstLine=\"720\"/></w:pPr>{runs}</w:p>")
}


fn run_w_review(text: &str, bold: bool, italic: bool, underline: bool) -> String {
    let mut props = String::from("<w:rFonts w:ascii=\"Arial\" w:hAnsi=\"Arial\" w:eastAsia=\"Arial\" w:cs=\"Arial\"/><w:spacing w:val=\"-6\"/><w:sz w:val=\"32\"/><w:szCs w:val=\"32\"/>");
    if bold { props.push_str("<w:b/><w:bCs/>"); }
    if italic { props.push_str("<w:i/><w:iCs/>"); }
    if underline { props.push_str("<w:u w:val=\"single\"/>"); }
    format!("<w:r><w:rPr>{props}</w:rPr><w:t xml:space=\"preserve\">{}</w:t></w:r>", xml_text(text))
}

fn paragraph_w_review(runs: &str, heading: bool) -> String {
    let indent = if heading { "" } else { "<w:ind w:firstLine=\"720\" w:right=\"0\"/>" };
    format!("<w:p><w:pPr><w:jc w:val=\"both\"/>{indent}</w:pPr>{runs}</w:p>")
}

fn first_char_upper(value: &str) -> String {
    let mut chars = value.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

fn w_review_source_ranges(text: &str, source_names: &[String]) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    for source in source_names {
        let clean = source.trim().trim_matches('«').trim_matches('»').trim();
        if clean.is_empty() { continue; }
        let variants = [clean.to_string(), first_char_upper(clean)];
        for variant in variants {
            let pattern = format!(r"(?i)«{}»", regex::escape(&variant));
            if let Ok(re) = Regex::new(&pattern) {
                for mat in re.find_iter(text) { ranges.push((mat.start(), mat.end())); }
            }
        }
    }
    // A bibliographic website name may be absent from the article pool's
    // source_names. Still italicize it once the citation is canonicalized.
    let domain = Regex::new(r"(?i)«(?:[a-z0-9-]+\.)+[a-z]{2,24}»")
        .expect("valid quoted website source regex");
    for matched in domain.find_iter(text) {
        ranges.push((matched.start(), matched.end()));
    }
    // In bibliography-style trailing parentheses, each «quoted» outlet is a
    // citation even if the publication supplied a spelling variant not in the
    // current source_names. This is restricted to a final all-quoted list:
    // narrative quotations elsewhere must NEVER be italicized as outlets.
    let cited=Regex::new(r"\((?:«[^»\n]{2,160}»(?:,\s*)?)+\)\s*\.?\s*$")
        .expect("valid trailing quoted citations");
    let quoted=Regex::new(r"«[^»\n]{2,160}»").expect("valid quoted citation");
    if let Some(list)=cited.find(text) {
        for item in quoted.find_iter(list.as_str()) {
            ranges.push((list.start()+item.start(),list.start()+item.end()));
        }
    }
    ranges.sort_unstable();
    ranges.dedup();
    ranges
}

fn w_review_exact_ranges(text: &str, phrases: &[String]) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    for phrase in phrases {
        let needle = phrase.trim();
        if needle.is_empty() { continue; }
        let mut offset = 0usize;
        while let Some(found) = text[offset..].find(needle) {
            let start = offset + found;
            let end = start + needle.len();
            ranges.push((start, end));
            offset = end;
            if offset >= text.len() { break; }
        }
    }
    ranges
}

fn range_contains(ranges: &[(usize, usize)], start: usize, end: usize) -> bool {
    ranges.iter().any(|(a, b)| start >= *a && end <= *b)
}

// Format canonical outlet names and trailing citations without asking the model
// or the operator to place guillemets or punctuation. Preserve the facts and
// wording of the editor's master text.
fn w_review_media_key(value: &str) -> String {
    value.trim()
        .trim_matches(|ch: char| matches!(ch, '«' | '»' | '"' | '“' | '”'))
        .replace('‑', "-").replace('–', "-").replace('—', "-")
        .to_lowercase()
}

fn w_review_media_name(value: &str, names: &[String]) -> Option<String> {
    let wanted=w_review_media_key(value);
    let known=names.iter()
        .map(|x|x.trim().trim_matches('«').trim_matches('»').trim())
        .find(|x|!x.is_empty()&&w_review_media_key(x)==wanted)
        .map(|x|x.to_string());
    if known.is_some() { return known; }
    // Accept a bare website only inside a trailing source list.
    // Never rewrite ordinary parenthetical explanations or dates.
    let domain=Regex::new(r"(?i)^(?:[a-z0-9-]+\.)+[a-z]{2,24}$")
        .expect("valid media website domain regex");
    if domain.is_match(&wanted) { Some(wanted) } else { None }
}

fn w_review_wrap_media_names(value: &str, names: &[String]) -> String {
    let mut sources=names.iter().map(|x|x.trim().trim_matches('«').trim_matches('»').trim().to_string())
        .filter(|x|!x.is_empty()).collect::<Vec<_>>();
    sources.sort_by_key(|x|std::cmp::Reverse(x.len()));
    sources.dedup();
    let mut result=value.to_string();
    for name in sources {
        // Accept English straight-quoted names but output Russian guillemets.
        result=result.replace(&format!("\"{name}\""),&format!("«{name}»"));
        let Ok(re)=Regex::new(&regex::escape(&name)) else {continue};
        let original=result.clone();
        let mut out=String::new();
        let mut cursor=0;
        for matched in re.find_iter(&original) {
            let prev=original[..matched.start()].chars().next_back();
            let next=original[matched.end()..].chars().next();
            let whole_word=!prev.is_some_and(|c|c.is_alphanumeric()||c=='_')
                && !next.is_some_and(|c|c.is_alphanumeric()||c=='_');
            out.push_str(&original[cursor..matched.start()]);
            if whole_word && !(prev==Some('«')&&next==Some('»')) {
                out.push_str(&format!("«{}»",matched.as_str()));
            } else {
                out.push_str(matched.as_str());
            }
            cursor=matched.end();
        }
        out.push_str(&original[cursor..]);
        result=out;
    }
    result
}

// A citation belongs before the sentence's final period:
//   "Text. (CNN, Bloomberg)" -> "Text («CNN», «Bloomberg»)."
// Only transform parentheses when EVERY item is a known source. Other
// parentheses, dates, or editorial explanations remain intact.
fn w_review_format_media_citations(text: &str, source_names: &[String]) -> String {
    let citation=Regex::new(r"(?s)^(.*?)\s*\(([^()\n]{2,240})\)\s*\.?\s*$")
        .expect("valid trailing source list pattern");
    let mut fixed=text.trim().to_string();
    if let Some(caps)=citation.captures(&fixed) {
        let raw=caps.get(2).map(|m|m.as_str()).unwrap_or("");
        let candidates=raw.split(',').map(str::trim).collect::<Vec<_>>();
        let resolved=candidates.iter()
            .map(|c|w_review_media_name(c,source_names))
            .collect::<Option<Vec<_>>>();
        if !candidates.is_empty() {
            if let Some(names)=resolved {
                let body=caps.get(1).map(|m|m.as_str()).unwrap_or("")
                    .trim_end().trim_end_matches('.').trim_end();
                fixed=format!("{body} ({}).",names.iter()
                    .map(|name|format!("«{name}»")).collect::<Vec<_>>().join(", "));
            }
        }
    }
    w_review_wrap_media_names(&fixed,source_names)
}

fn w_review_runs(text: &str, first_paragraph: bool, source_names: &[String], bold_phrases: &[String], source_link_rels: &[(String, String)]) -> String {
    let source_ranges = w_review_source_ranges(text, source_names);
    let normalized_bold_phrases: Vec<String> = bold_phrases.iter().map(|phrase| sanitize_l_monitor_text(phrase).replace("**", "").replace("__", "")).collect();
    let mut bold_ranges = w_review_exact_ranges(text, &normalized_bold_phrases);

    if first_paragraph && text.starts_with('«') {
        if let Some(close) = text.find('»') {
            bold_ranges.push((0, close + '»'.len_utf8()));
        }
    }

    let mut cuts = vec![0usize, text.len()];
    for (a, b) in source_ranges.iter().chain(bold_ranges.iter()) {
        cuts.push(*a); cuts.push(*b);
    }
    cuts.sort_unstable();
    cuts.dedup();

    let mut result = String::new();
    for pair in cuts.windows(2) {
        let start = pair[0]; let end = pair[1];
        if start >= end { continue; }
        let slice = &text[start..end];
        let is_source = range_contains(&source_ranges, start, end);
        let bold = !is_source && range_contains(&bold_ranges, start, end);
        let italic = bold || is_source;
        let formatted = run_w_review(slice, bold, italic, false);
        if let Some((_, rel_id)) = source_link_rels.iter().find(|(name, _)| {
            let quoted = format!("«{name}»");
            quoted == slice || quoted.eq_ignore_ascii_case(slice)
        }) {
            result.push_str(&format!("<w:hyperlink r:id=\"{}\" w:history=\"1\">{formatted}</w:hyperlink>", rel_id));
        } else {
            result.push_str(&formatted);
        }
    }
    if result.is_empty() { result.push_str(&run_w_review(text, false, false, false)); }
    result
}


fn sanitize_l_monitor_text(value: &str) -> String {
    let base = sanitize_editorial_text(value);
    let abbreviations = Regex::new(r"(?i)\b(тыс|млн|млрд|трлн)\.?(\s|$)").expect("valid abbreviation regex");
    let with_abbreviations = abbreviations.replace_all(&base, "$1.$2");
    let initials_pair = Regex::new(r"\b([А-ЯЁA-Z])\.\s+([А-ЯЁA-Z])\.").expect("valid initials regex");
    let compact_pairs = initials_pair.replace_all(&with_abbreviations, "$1.$2.");
    let initial_surname = Regex::new(r"\b([А-ЯЁA-Z])\.\s+([А-ЯЁA-Z][А-ЯЁа-яёA-Za-z-]+)").expect("valid initial surname regex");
    initial_surname.replace_all(&compact_pairs, "$1.$2").to_string()
}

fn title_separator(title: &str) -> &'static str {
    match title.chars().last() {
        Some('.' | '!' | '?' | '…' | '»') => " ",
        _ => ". ",
    }
}



fn sanitize_transcription_text(value: &str) -> String {
    let omission = Regex::new(r"\[\s*(?:…|\.{3})\s*\]").expect("valid omission regex");
    let spaces = Regex::new(r"[ \t]{2,}").expect("valid spaces regex");
    let cleaned = omission.replace_all(value, " ");
    let compact = spaces.replace_all(cleaned.trim(), " ");
    let mut quoted = String::with_capacity(compact.len());
    let mut opening_straight_quote = true;
    for ch in compact.chars() {
        match ch {
            '«' => quoted.push('«'),
            '»' => quoted.push('»'),
            '“' | '„' | '‟' => quoted.push('«'),
            '”' => quoted.push('»'),
            '"' => {
                quoted.push(if opening_straight_quote { '«' } else { '»' });
                opening_straight_quote = !opening_straight_quote;
            }
            '—' => quoted.push('–'),
            _ => quoted.push(ch),
        }
    }
    let spaced_dash = Regex::new(r"\s-\s").expect("valid spaced dash regex");
    let normalized = spaced_dash.replace_all(&quoted, " – ");
    let abbreviations = Regex::new(r"(?i)\b(тыс|млн|млрд|трлн)\.?(\s|$)").expect("valid abbreviation regex");
    let with_abbreviations = abbreviations.replace_all(normalized.trim(), "$1.$2");
    let initials_pair = Regex::new(r"\b([А-ЯЁA-Z])\.\s+([А-ЯЁA-Z])\.").expect("valid initials pair");
    let compact_pairs = initials_pair.replace_all(&with_abbreviations, "$1.$2.");
    let initial_surname = Regex::new(r"\b([А-ЯЁA-Z])\.\s+([А-ЯЁA-Z][А-ЯЁа-яёA-Za-z-]+)").expect("valid initial surname");
    initial_surname.replace_all(&compact_pairs, "$1.$2").to_string()
}

fn strip_tiktok_symbols(value: &str) -> String {
    let mut cleaned = String::new();
    for ch in value.chars() {
        let n = ch as u32;
        // Emoji pictographs, flags, modifier sequences, keycaps and joiners.
        if (0x1F000..=0x1FAFF).contains(&n)
            || (0x2600..=0x27BF).contains(&n)
            || (0xFE00..=0xFE0F).contains(&n)
            || (0x1F3FB..=0x1F3FF).contains(&n)
            || n == 0x200D || n == 0x20E3 || n == 0x00A9 || n == 0x00AE
            || n == 0x2122 || n == 0x3030 || n == 0x303D
        { continue; }
        cleaned.push(ch);
    }
    cleaned
}

fn clean_tiktok_comment(value: &str) -> String {
    let without_symbols = strip_tiktok_symbols(value);
    let normalized = sanitize_transcription_text(&without_symbols);
    let before_punctuation = Regex::new(r"\s+([,.;:!?])").expect("punctuation regex");
    let no_before = before_punctuation.replace_all(&normalized, "$1");
    let after_punctuation = Regex::new(r"([,;:!?])([А-Яа-яЁёA-Za-z])").expect("spacing regex");
    let with_after = after_punctuation.replace_all(&no_before, "$1 $2");
    let bare_dash = Regex::new(r"([А-Яа-яЁёA-Za-z])\s*-\s+([А-Яа-яЁёA-Za-z])").expect("speech dash regex");
    let dashed = bare_dash.replace_all(&with_after, "$1 – $2");
    let whitespace = Regex::new(r"\s+").expect("whitespace regex");
    let clean = whitespace.replace_all(dashed.trim(), " ").trim().to_string();
    if clean.is_empty() { return clean; }
    let mut chars = clean.chars();
    let first = chars.next().unwrap();
    format!("{}{}", first.to_uppercase(), chars.as_str())
}

fn run_transcription(text: &str, bold: bool, italic: bool) -> String {
    let mut props = String::from("<w:rFonts w:ascii=\"Times New Roman\" w:hAnsi=\"Times New Roman\" w:eastAsia=\"Times New Roman\" w:cs=\"Times New Roman\"/><w:spacing w:val=\"-2\"/><w:sz w:val=\"32\"/><w:szCs w:val=\"32\"/>");
    if bold { props.push_str("<w:b/><w:bCs/>"); }
    if italic { props.push_str("<w:i/><w:iCs/>"); }
    format!("<w:r><w:rPr>{props}</w:rPr><w:t xml:space=\"preserve\">{}</w:t></w:r>", xml_text(text))
}

fn paragraph_transcription(runs: &str) -> String {
    format!("<w:p><w:pPr><w:ind w:firstLine=\"720\"/><w:jc w:val=\"both\"/></w:pPr>{runs}</w:p>")
}

fn paragraph_transcription_blank() -> String {
    "<w:p><w:pPr><w:jc w:val=\"both\"/></w:pPr></w:p>".to_string()
}

fn transcription_italic_ranges(text: &str) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    for pattern in [r"«TikTok»", r"«[A-Za-z0-9_.-]{3,40}»"] {
        let re = Regex::new(pattern).expect("valid transcription italic regex");
        for mat in re.find_iter(text) { ranges.push((mat.start(), mat.end())); }
    }
    let named_author = Regex::new(r"([А-ЯЁ][а-яё]+)\s*\(«[A-Za-z0-9_.-]{3,40}»\)").expect("valid named author regex");
    for captures in named_author.captures_iter(text) {
        if let Some(author) = captures.get(1) { ranges.push((author.start(), author.end())); }
    }
    ranges.sort_unstable();
    ranges.dedup();
    ranges
}

fn transcription_runs(text: &str, accents: &[String]) -> String {
    let normalized_accents: Vec<String> = accents.iter()
        .map(|value| sanitize_transcription_text(value))
        .filter(|value| !value.trim().is_empty())
        .collect();
    let bold_ranges = w_review_exact_ranges(text, &normalized_accents);
    let italic_ranges = transcription_italic_ranges(text);
    let mut cuts = vec![0usize, text.len()];
    for (start, end) in bold_ranges.iter().chain(italic_ranges.iter()) { cuts.push(*start); cuts.push(*end); }
    cuts.sort_unstable();
    cuts.dedup();
    let mut result = String::new();
    for pair in cuts.windows(2) {
        let start = pair[0];
        let end = pair[1];
        if start >= end { continue; }
        let bold = range_contains(&bold_ranges, start, end);
        let italic = bold || range_contains(&italic_ranges, start, end);
        result.push_str(&run_transcription(&text[start..end], bold, italic));
    }
    if result.is_empty() { result.push_str(&run_transcription(text, false, false)); }
    result
}

pub fn export_tiktok_transcript_docx(path: &Path, text: &str, comments: &[String], accents: &[String]) -> Result<(), String> {
    if text.trim().is_empty() && comments.iter().all(|comment| comment.trim().is_empty()) { return Err("Нет текста или комментариев для экспорта.".to_string()); }
    if path.extension().and_then(|value| value.to_str()).map(|value| value.eq_ignore_ascii_case("docx")) != Some(true) {
        return Err("Файл транскрипции должен иметь расширение .docx".to_string());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Не удалось создать каталог транскрипции: {e}"))?;
    }

    let cleaned_text = sanitize_transcription_text(&strip_tiktok_symbols(text));
    let spoken = cleaned_text.trim().trim_start_matches('«').trim_end_matches('»').trim();
    let spoken = spoken.trim_end_matches('.').trim();
    // Frontend passes the account handle in the previously unused accents slot.
    // Keep parentheses regular, but italicize «handle» using transcription_italic_ranges.
    let handle = accents.first().map(|value| value.trim().trim_start_matches('@'))
        .filter(|value| !value.is_empty() && value.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-'));
    let speech_line = match handle {
        Some(nick) => format!("«{spoken}» («{nick}»)"),
        None => format!("«{spoken}»"),
    };
    let mut body = String::new();
    body.push_str(&paragraph_transcription_blank());
    if !spoken.is_empty() {
        body.push_str(&paragraph_transcription(&transcription_runs(&speech_line, &[])));
    }

    let cleaned_comments: Vec<String> = comments.iter()
        .map(|value| clean_tiktok_comment(value).trim_end_matches('.').trim().to_string())
        .filter(|value| !value.is_empty())
        .take(30)
        .collect();
    if !cleaned_comments.is_empty() {
        let joined = format!("Комментарии: {}.", cleaned_comments.iter()
            .map(|value| format!("«{}»", value))
            .collect::<Vec<_>>()
            .join("; "));
        body.push_str(&paragraph_transcription(&transcription_runs(&joined, &[])));
    }

    body.push_str("<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:left=\"1276\" w:right=\"707\" w:gutter=\"0\" w:header=\"720\" w:top=\"1135\" w:footer=\"0\" w:bottom=\"851\"/><w:docGrid w:type=\"default\" w:linePitch=\"272\" w:charSpace=\"0\"/></w:sectPr>");

    let document = format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><w:body>{body}</w:body></w:document>");
    let styles = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii=\"Times New Roman\" w:hAnsi=\"Times New Roman\" w:eastAsia=\"Times New Roman\" w:cs=\"Times New Roman\"/><w:spacing w:val=\"-2\"/><w:sz w:val=\"32\"/><w:szCs w:val=\"32\"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr/></w:pPrDefault></w:docDefaults><w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/><w:qFormat/><w:rPr><w:rFonts w:ascii=\"Times New Roman\" w:hAnsi=\"Times New Roman\" w:eastAsia=\"Times New Roman\" w:cs=\"Times New Roman\"/><w:spacing w:val=\"-2\"/><w:sz w:val=\"32\"/><w:szCs w:val=\"32\"/></w:rPr></w:style></w:styles>";
    let root_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>";
    let doc_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/></Relationships>";
    let content_types = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/><Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/></Types>";

    let file = File::create(path).map_err(|e| format!("Не удалось создать DOCX транскрипции: {e}"))?;
    let mut zip = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for (name, content) in [
        ("[Content_Types].xml", content_types.to_string()),
        ("_rels/.rels", root_rels.to_string()),
        ("word/document.xml", document),
        ("word/styles.xml", styles.to_string()),
        ("word/_rels/document.xml.rels", doc_rels.to_string()),
    ] {
        zip.start_file(name, options).map_err(|e| format!("Не удалось создать часть DOCX {name}: {e}"))?;
        zip.write_all(content.as_bytes()).map_err(|e| format!("Не удалось записать часть DOCX {name}: {e}"))?;
    }
    zip.finish().map_err(|e| format!("Не удалось завершить DOCX транскрипции: {e}"))?;
    Ok(())
}


#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TikTokMultiTranscript {
    pub url: String,
    pub text: String,
    pub image_text: String,
    pub comments: Vec<String>,
}

/// The multi-video export deliberately keeps texts and comments grouped by video.
/// The legacy single-video export and its template remain unchanged.
pub fn export_tiktok_multi_docx(path: &Path, items: &[TikTokMultiTranscript]) -> Result<(), String> {
    if items.is_empty() || items.len() > 5 {
        return Err("Можно экспортировать от 1 до 5 видео.".to_string());
    }
    if path.extension().and_then(|v| v.to_str()).map(|v|v.eq_ignore_ascii_case("docx")) != Some(true) {
        return Err("Укажите файл .docx".to_string());
    }
    let mut body = String::new();
    body.push_str(&paragraph_transcription_blank());
    let mut unique = std::collections::HashSet::new();
    for (index, item) in items.iter().enumerate() {
        let url = reqwest::Url::parse(&item.url).map_err(|_| "Неверный URL TikTok".to_string())?;
        let hostname = url.host_str().unwrap_or("");
        if url.scheme() != "https" || !["www.tiktok.com","tiktok.com"].contains(&hostname)
            || !url.path().contains("/video/") || !unique.insert(item.url.clone()) {
            return Err("Неверная или повторная ссылка на видео.".to_string());
        }
        if item.text.chars().count() > 40_000 || item.image_text.chars().count() > 10_000 || item.comments.len() > 30 {
            return Err("Превышен лимит текста или комментариев.".to_string());
        }
        let header = format!("Видео {}", index + 1);
        body.push_str(&paragraph_transcription(&run(&header, true, false, 32, None, false)));
        body.push_str(&paragraph_transcription(&run(&item.url, false, false, 28, None, false)));
        let text = sanitize_transcription_text(&strip_tiktok_symbols(&item.text));
        if !text.trim().is_empty() {
            body.push_str(&paragraph_transcription(&run("Текст для экспорта", true, false, 28, None, false)));
            body.push_str(&paragraph_transcription(&transcription_runs(text.trim(), &[])));
        }
        if !item.image_text.trim().is_empty() {
            body.push_str(&paragraph_transcription(&run("Текст на видео", true, false, 28, None, false)));
            body.push_str(&paragraph_transcription(&transcription_runs(item.image_text.trim(), &[])));
        }
        let comments = item.comments.iter()
            .map(|v| clean_tiktok_comment(v).trim().to_string())
            .filter(|v| !v.is_empty()).take(30).collect::<Vec<_>>();
        if !comments.is_empty() {
            body.push_str(&paragraph_transcription(&run("Комментарии", true, false, 28, None, false)));
            for comment in comments {
                body.push_str(&paragraph_transcription(&transcription_runs(&format!("«{}»", comment), &[])));
            }
        }
        body.push_str(&paragraph_transcription_blank());
    }
    body.push_str("<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:left=\"1276\" w:right=\"707\" w:top=\"1135\" w:bottom=\"851\"/></w:sectPr>");
    let document = format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body>{body}</w:body></w:document>");
    let styles = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii=\"Times New Roman\" w:hAnsi=\"Times New Roman\"/><w:sz w:val=\"28\"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>";
    let root_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>";
    let doc_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/></Relationships>";
    let types = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/><Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/></Types>";
    if let Some(parent) = path.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
    let file = File::create(path).map_err(|e| e.to_string())?;
    let mut zip = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for (name, content) in [
        ("[Content_Types].xml", types.to_string()),
        ("_rels/.rels", root_rels.to_string()),
        ("word/document.xml", document),
        ("word/styles.xml", styles.to_string()),
        ("word/_rels/document.xml.rels", doc_rels.to_string()),
    ] {
        zip.start_file(name, options).map_err(|e|e.to_string())?;
        zip.write_all(content.as_bytes()).map_err(|e|e.to_string())?;
    }
    zip.finish().map_err(|e| e.to_string())?;
    Ok(())
}

fn decode_word_xml(value: &str) -> String {
    value
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

pub fn extract_w_review_sample(path: &Path) -> Result<String, String> {
    let extension = path.extension().and_then(|value| value.to_str()).unwrap_or_default().to_lowercase();
    if extension == "txt" {
        let text = fs::read_to_string(path).map_err(|e| format!("Не удалось прочитать TXT-образец: {e}"))?;
        let clean = text.trim().to_string();
        if clean.is_empty() { return Err("Образец пуст.".to_string()); }
        return Ok(clean);
    }
    if extension != "docx" {
        return Err("Для образцов W-Review поддерживаются DOCX и TXT.".to_string());
    }

    let file = File::open(path).map_err(|e| format!("Не удалось открыть DOCX-образец: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Некорректный DOCX-образец: {e}"))?;
    let mut document = archive.by_name("word/document.xml").map_err(|e| format!("В DOCX нет word/document.xml: {e}"))?;
    let mut xml = String::new();
    use std::io::Read;
    document.read_to_string(&mut xml).map_err(|e| format!("Не удалось прочитать XML DOCX: {e}"))?;

    let paragraph_re = Regex::new(r"(?s)<w:p\b[^>]*>(.*?)</w:p>").expect("valid paragraph regex");
    let text_re = Regex::new(r"(?s)<w:t(?:\s[^>]*)?>(.*?)</w:t>").expect("valid text regex");
    let mut paragraphs = Vec::new();
    for paragraph in paragraph_re.captures_iter(&xml) {
        let inner = paragraph.get(1).map(|value| value.as_str()).unwrap_or("");
        let mut text = String::new();
        for part in text_re.captures_iter(inner) {
            if let Some(value) = part.get(1) { text.push_str(&decode_word_xml(value.as_str())); }
        }
        let clean = text.replace('\u{00A0}', " ").trim().to_string();
        if !clean.is_empty() { paragraphs.push(clean); }
    }
    let result = paragraphs.join("\n\n");
    if result.trim().is_empty() { return Err("В DOCX-образце не найден текст.".to_string()); }
    if result.chars().count() > 30000 { return Err("Один образец W-Review не должен превышать 30 000 знаков.".to_string()); }
    Ok(result)
}

#[derive(Debug, Deserialize)]
pub struct WReviewSourceLink {
    pub name: String,
    pub url: String,
}

pub fn export_w_review_docx(path: &Path, text: &str, source_names: &[String], section_titles: &[String], bold_phrases: &[String], source_links: &[WReviewSourceLink]) -> Result<(), String> {
    if text.trim().is_empty() { return Err("Итоговый текст W-Review пуст.".to_string()); }
    if path.extension().and_then(|value| value.to_str()).map(|value| value.eq_ignore_ascii_case("docx")) != Some(true) {
        return Err("Файл W-Review должен иметь расширение .docx".to_string());
    }
    if let Some(parent) = path.parent() { fs::create_dir_all(parent).map_err(|e| format!("Не удалось создать каталог W-Review: {e}"))?; }
    let file = File::create(path).map_err(|e| format!("Не удалось создать DOCX W-Review: {e}"))?;
    let mut zip = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);

    // The document is a view of the current operator master text, not a
    // model rewrite or an implicit typographic rewrite.
    // Permanent built-in W-Review Word styling, like the SEP exporter.
    // Remove only model-control Markdown / standalone pseudo headings.
    // Never use stylistic sample texts or a path to a user Word template.
    let pseudo_heading=Regex::new(r"(?m)[ \t]+\*\*«[^»\n]{5,95}»\*\*[ \t]*$").expect("pseudo heading regex");
    let prose=pseudo_heading.replace_all(text.trim(),"");
    let cleaned=prose.replace("**","").replace("__","");
    // Hyperlink only names that have an unambiguous original publication URL.
    let mut source_link_rels: Vec<(String, String)> = Vec::new();
    let mut source_hyperlinks = String::new();
    for link in source_links.iter().filter(|item| {
        let url = item.url.trim();
        (url.starts_with("https://") || url.starts_with("http://"))
            && !item.name.trim().is_empty() && url.len() <= 2048
    }) {
        if source_link_rels.iter().any(|(name, _)| name == link.name.trim()) { continue; }
        let rid = format!("rId{}", source_link_rels.len() + 2);
        source_hyperlinks.push_str(&format!(
          "<Relationship Id=\"{rid}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"{}\" TargetMode=\"External\"/>",
          xml_attr(link.url.trim())
        ));
        source_link_rels.push((link.name.trim().to_string(), rid));
    }
    let blocks = Regex::new(r"\n\s*\n+").expect("valid paragraph split regex");
    let mut body = String::new();
    let mut prose_index = 0usize;
    for block in blocks.split(&cleaned).map(str::trim).filter(|value| !value.is_empty()) {
        let is_heading = section_titles.iter().any(|title| title.trim() == block);
        if is_heading {
            let runs = run_w_review(block, false, true, true);
            body.push_str(&paragraph_w_review(&runs, true));
        } else {
            let formatted_block = w_review_format_media_citations(block, source_names);
            let runs = w_review_runs(&formatted_block, prose_index == 0, source_names, bold_phrases, &source_link_rels);
            body.push_str(&paragraph_w_review(&runs, false));
            prose_index += 1;
        }
    }
    body.push_str("<w:sectPr><w:type w:val=\"nextPage\"/><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:left=\"1260\" w:right=\"747\" w:gutter=\"0\" w:header=\"0\" w:top=\"1418\" w:footer=\"0\" w:bottom=\"851\"/><w:pgNumType w:fmt=\"decimal\"/><w:docGrid w:type=\"default\" w:linePitch=\"360\" w:charSpace=\"0\"/></w:sectPr>");

    let document = format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><w:body>{body}</w:body></w:document>");
    let styles = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii=\"Arial\" w:hAnsi=\"Arial\" w:eastAsia=\"Arial\" w:cs=\"Arial\"/><w:spacing w:val=\"-6\"/><w:sz w:val=\"32\"/><w:szCs w:val=\"32\"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr/></w:pPrDefault></w:docDefaults><w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/><w:qFormat/><w:rPr><w:rFonts w:ascii=\"Arial\" w:hAnsi=\"Arial\" w:eastAsia=\"Arial\" w:cs=\"Arial\"/><w:spacing w:val=\"-6\"/><w:sz w:val=\"32\"/><w:szCs w:val=\"32\"/></w:rPr></w:style></w:styles>";
    let root_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>";
    let doc_rels = format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>{source_hyperlinks}</Relationships>");
    let content_types = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/><Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/></Types>";

    for (name, content) in [
        ("[Content_Types].xml", content_types.to_string()),
        ("_rels/.rels", root_rels.to_string()),
        ("word/document.xml", document),
        ("word/styles.xml", styles.to_string()),
        ("word/_rels/document.xml.rels", doc_rels.to_string()),
    ] {
        zip.start_file(name, options).map_err(|e| format!("Не удалось создать часть DOCX {name}: {e}"))?;
        zip.write_all(content.as_bytes()).map_err(|e| format!("Не удалось записать часть DOCX {name}: {e}"))?;
    }
    zip.finish().map_err(|e| format!("Не удалось завершить DOCX W-Review: {e}"))?;
    Ok(())
}

pub fn export_docx(path: &Path, date: &str, items: &[ReportExportItem], monitor_key: &str) -> Result<(), String> {
    if items.is_empty() { return Err("В обзор не добавлено ни одного материала.".to_string()); }
    if path.extension().and_then(|value| value.to_str()).map(|value| value.eq_ignore_ascii_case("docx")) != Some(true) {
        return Err("Файл отчёта должен иметь расширение .docx".to_string());
    }
    if let Some(parent) = path.parent() { fs::create_dir_all(parent).map_err(|e| format!("Не удалось создать каталог отчёта: {e}"))?; }
    let file = File::create(path).map_err(|e| format!("Не удалось создать DOCX: {e}"))?;
    let mut zip = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let is_l_monitor = monitor_key == "lukashenko";

    let mut body = String::new();
    if !is_l_monitor {
        body.push_str(&paragraph(&run(if monitor_key == "bank_ru" { "Обзор банковского сектора" } else if monitor_key == "bank_be" { "Агляд банкаўскага сектара" } else if monitor_key == "world_trends" { "World News Trends" } else { "Обзор критических материалов в СМИ" }, true, false, 32, None, false), "center", None));
        body.push_str(&paragraph(&run(date.trim(), true, false, 32, None, false), "center", None));
        body.push_str(&paragraph("", "both", None));
    }

    let mut hyperlink_rels = String::new();
    let mut next_rid = 2usize;
    for item in items {
        if is_l_monitor {
            let cleaned_title = sanitize_l_monitor_text(item.title.trim());
            let raw_text = item.text.trim();
            let cleaned_text = if raw_text.is_empty() { String::new() } else { sanitize_l_monitor_text(raw_text) };

            let mut runs = run(&source_label(&item.source), false, true, 32, None, false);
            if !item.location.trim().is_empty() {
                runs.push_str(&run(&format!(" ({})", item.location.trim()), false, false, 32, None, false));
            }
            runs.push_str(&run(": «", false, false, 32, None, false));
            runs.push_str(&run(&cleaned_title, true, true, 32, None, false));
            if !cleaned_text.is_empty() {
                runs.push_str(&run(title_separator(&cleaned_title), false, false, 32, None, false));
                runs.push_str(&run(&cleaned_text, false, false, 32, None, false));
            }
            runs.push_str(&run("».", false, false, 32, None, false));
            body.push_str(&paragraph_l_monitor(&runs));
            continue;
        }

        let raw_text = if item.text.trim().is_empty() { item.title.trim() } else { item.text.trim() };
        let cleaned_text = sanitize_editorial_text(raw_text);
        let text = cleaned_text.as_str();
        let (first, rest) = split_first_sentence(text);
        let mut runs = run(&source_label(&item.source), false, true, 32, None, false);
        if !item.location.trim().is_empty() {
            runs.push_str(&run(&format!(" ({})", item.location.trim()), false, false, 32, None, false));
        }
        runs.push_str(&run(": «", false, false, 32, None, false));
        runs.push_str(&run(first, true, true, 32, None, false));
        if !rest.is_empty() { runs.push_str(&run(&format!(" {rest}"), false, false, 32, None, false)); }
        runs.push_str(&run("».", false, false, 32, None, false));
        body.push_str(&paragraph(&runs, "both", Some(709)));

        if !item.url.trim().is_empty() {
            let rid = format!("rId{next_rid}");
            next_rid += 1;
            let link_run = run(item.url.trim(), false, false, 24, Some("0563C1"), true);
            let hyperlink = format!("<w:hyperlink r:id=\"{rid}\" w:history=\"1\">{link_run}</w:hyperlink>");
            body.push_str(&paragraph(&hyperlink, "left", Some(709)));
            hyperlink_rels.push_str(&format!("<Relationship Id=\"{rid}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"{}\" TargetMode=\"External\"/>", xml_attr(item.url.trim())));
        }
        body.push_str(&paragraph("", "both", None));
    }

    if is_l_monitor {
        body.push_str("<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:left=\"1276\" w:right=\"707\" w:gutter=\"0\" w:header=\"720\" w:top=\"1135\" w:footer=\"0\" w:bottom=\"851\"/><w:docGrid w:type=\"default\" w:linePitch=\"272\" w:charSpace=\"0\"/></w:sectPr>");
    } else {
        body.push_str("<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"1134\" w:right=\"709\" w:bottom=\"1276\" w:left=\"1276\" w:header=\"708\" w:footer=\"708\" w:gutter=\"0\"/></w:sectPr>");
    }

    let document = format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><w:body>{body}</w:body></w:document>");
    let styles = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii=\"Times New Roman\" w:hAnsi=\"Times New Roman\" w:eastAsia=\"Times New Roman\" w:cs=\"Times New Roman\"/><w:sz w:val=\"32\"/><w:szCs w:val=\"32\"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr/></w:pPrDefault></w:docDefaults><w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/><w:qFormat/><w:rPr><w:rFonts w:ascii=\"Times New Roman\" w:hAnsi=\"Times New Roman\" w:eastAsia=\"Times New Roman\" w:cs=\"Times New Roman\"/><w:sz w:val=\"32\"/><w:szCs w:val=\"32\"/></w:rPr></w:style></w:styles>";
    let root_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>";
    let doc_rels = format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>{hyperlink_rels}</Relationships>");
    let content_types = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/><Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/></Types>";

    for (name, content) in [
        ("[Content_Types].xml", content_types.to_string()),
        ("_rels/.rels", root_rels.to_string()),
        ("word/document.xml", document),
        ("word/styles.xml", styles.to_string()),
        ("word/_rels/document.xml.rels", doc_rels),
    ] {
        zip.start_file(name, options).map_err(|e| format!("Не удалось создать часть DOCX {name}: {e}"))?;
        zip.write_all(content.as_bytes()).map_err(|e| format!("Не удалось записать часть DOCX {name}: {e}"))?;
    }
    zip.finish().map_err(|e| format!("Не удалось завершить DOCX: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod w_review_format_contract_tests {
    use super::*;

    fn names()->Vec<String> {
        ["CNN","Bloomberg","NBC News","The Guardian","Financial Times",
          "The Hill","cfr.org","Интерфакс-Украина"]
          .iter().map(|x|x.to_string()).collect()
    }
    #[test]
    fn citation_ends_after_parentheses_with_italicizable_quotes(){
        let text="Детали события подтверждены. (CNN, Bloomberg)";
        let actual=w_review_format_media_citations(text,&names());
        assert_eq!(actual,"Детали события подтверждены («CNN», «Bloomberg»).");
        assert_eq!(w_review_source_ranges(&actual,&names()).len(),2);
    }
    #[test]
    fn source_names_inside_prose_get_guillemets() {
        let actual=w_review_format_media_citations(
          "Как сообщила CNN, публикация Financial Times приводит цитату. (The Guardian, NBC News)",&names());
        assert_eq!(actual,
          "Как сообщила «CNN», публикация «Financial Times» приводит цитату («The Guardian», «NBC News»).");
    }
    #[test]
    fn normal_parentheses_are_not_misidentified_as_media(){
        let actual=w_review_format_media_citations("Указ подписан (в 2026 году).",&names());
        assert_eq!(actual,"Указ подписан (в 2026 году).");
    }
    #[test]
    fn non_breaking_hyphen_and_domain_citation_are_canonicalized(){
        let actual=w_review_format_media_citations("Документ. (Интерфакс‑Украина, cfr.org)",&names());
        assert_eq!(actual,"Документ («Интерфакс-Украина», «cfr.org»).");
    }
    #[test]
    fn website_domain_in_mixed_citation_is_canonicalized_and_italicized(){
        let actual=w_review_format_media_citations(
            "На поле боя. (cfr.org, «NBC News»)",&names());
        assert_eq!(actual,"На поле боя («cfr.org», «NBC News»).");
        assert_eq!(w_review_source_ranges(&actual,&names()).len(),2);
        let runs=w_review_runs(&actual,false,&names(),&[],&[]);
        assert!(runs.contains("<w:t xml:space=\"preserve\">«cfr.org»</w:t>"));
        assert_eq!(runs.matches("<w:i/><w:iCs/>").count(),2);
    }
    #[test]
    fn quoted_citations_with_unlisted_outlet_variants_are_italic_but_quotes_in_prose_are_not(){
        let names=vec!["CNN".to_string()];
        let line="Обозреватель назвал соглашение «подарком» для Кремля («Reuters», «CFR»).";
        let ranges=w_review_source_ranges(line,&names);
        assert_eq!(ranges.len(),2);
        let substrings=ranges.iter().map(|(a,b)| &line[*a..*b]).collect::<Vec<_>>();
        assert!(substrings.contains(&"«Reuters»"));
        assert!(substrings.contains(&"«CFR»"));
        assert!(!substrings.contains(&"«подарком»"));
        assert_eq!(w_review_runs(line,false,&names,&[],&[]).matches("<w:i/><w:iCs/>").count(),2);
    }
    #[test]
    fn only_domains_and_known_outlets_are_citation_sources(){
        assert_eq!(w_review_format_media_citations(
            "Факты. (cfr.org)",&names()),"Факты («cfr.org»).");
        assert_eq!(w_review_format_media_citations(
            "Текст (в октябре 2026 года).",&names()),"Текст (в октябре 2026 года).");
        assert_eq!(w_review_format_media_citations(
            "Текст. (cfr.org, в октябре)",&names()),"Текст. (cfr.org, в октябре)");
    }
    #[test]
    fn already_quoted_names_remain_single_quoted(){
        let actual=w_review_format_media_citations("«CNN» и «Bloomberg» привели данные",&names());
        assert_eq!(actual,"«CNN» и «Bloomberg» привели данные");
    }
}

#[path = "event_word.rs"]
mod event_word;
pub use event_word::{EventReport, export_event_report_docx};
