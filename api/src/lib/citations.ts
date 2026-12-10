/**
 * The model cites sources inline as [1], [2], [1, 3]. This module turns that text into
 * segments with citations, and then checks the citations against the actual passages:
 *
 * - a citation to a source number that was not provided is dropped and reported;
 * - every number in a cited sentence (amounts, dates, percentages, durations) must
 *   appear in at least one of the passages it cites, otherwise the sentence is flagged.
 *
 * The checks are deterministic. They cannot prove an answer right, but they catch the
 * most damaging kind of error in documents like contracts and reports: a wrong figure
 * presented next to a real citation.
 */

export interface Citation {
  /** Index into the message's sources array (0-based). */
  source: number;
  /** The lines of the passage that best support the sentence; highlighted in the UI. */
  quote: string;
}

export interface Segment {
  text: string;
  citations: Citation[];
  /** Figures in this segment that do not appear in any passage it cites. */
  unverified?: string[];
}

export interface ParsedAnswer {
  segments: Segment[];
  /** Figures that appear in text with no citation at all. */
  uncitedFigures: string[];
  invalidCitations: number[];
  citedCount: number;
  unverifiedCount: number;
}

const MARKER = /\s?\[(\d{1,2}(?:\s*,\s*\d{1,2})*)\](?!\()/g;

const STOP = new Set(
  "the and for are was were with that this from have has had not but any all can will shall may must its their there which what when where who how does into than then them they these those such each other also only our your his her you".split(
    " ",
  ),
);

const words = (s: string) =>
  (s.toLowerCase().match(/[a-z0-9][a-z0-9$%.,/-]*/g) ?? [])
    .map((w) => w.replace(/[.,]+$/, ""))
    .filter((w) => w.length >= 3 && !STOP.has(w));

/** Numbers that matter: 90, 1,200, 12.5, 2024, 15%. Single digits are ignored (list items, "1 of 2"). */
export function figures(text: string): string[] {
  const found = text.match(/\d[\d,]*(?:\.\d+)?/g) ?? [];
  return [...new Set(found.map((f) => f.replace(/,/g, "").replace(/\.0+$/, "")).filter((f) => f.length >= 2))];
}

function normaliseNumbers(text: string): string {
  return ` ${text.replace(/(\d),(?=\d{3}\b)/g, "$1")} `;
}

/** Picks the passage lines that share the most terms with the sentence. */
export function bestLines(sentence: string, passage: string, max = 3): string {
  const target = new Set([...words(sentence), ...figures(sentence)]);
  const scored = passage
    .split("\n")
    .map((line, i) => {
      const lw = new Set([...words(line), ...figures(line)]);
      let score = 0;
      for (const w of lw) if (target.has(w)) score += /\d/.test(w) ? 3 : 1;
      return { line, i, score };
    })
    .filter((l) => l.score > 0 && l.line.trim())
    .sort((a, b) => b.score - a.score || a.i - b.i);
  // Keep only lines that match about as well as the best one.
  const top = scored[0]?.score ?? 0;
  return scored
    .filter((l) => l.score * 2 >= top)
    .slice(0, max)
    .sort((a, b) => a.i - b.i)
    .map((l) => l.line)
    .join("\n");
}

/** The sentence a citation marker belongs to: the text since the previous sentence end or marker. */
function lastSentence(text: string): string {
  const trimmed = text.trimEnd();
  const parts = trimmed.split(/(?<=[.!?:;])\s+|\n+/);
  const last = parts[parts.length - 1] ?? trimmed;
  // A marker right after a period cites the whole sentence before it.
  return last.length < 15 && parts.length > 1 ? `${parts[parts.length - 2]} ${last}` : last;
}

/**
 * Some models (gpt-oss among them) write citations as 【1】 or 【1†L3-L5】 even when told to
 * use [1]. Normalise every variant to [n] before parsing.
 */
export function normaliseMarkers(text: string): string {
  return text.replace(/【\s*(\d{1,2}(?:\s*[,，]\s*\d{1,2})*)(?:†[^】]*)?\s*】/g, (_, nums: string) => `[${nums.replace(/，/g, ",")}]`);
}

export function parseAnswer(raw: string, passages: string[]): ParsedAnswer {
  const text = normaliseMarkers(raw);
  const segments: Segment[] = [];
  const invalid = new Set<number>();
  let last = 0;
  let m: RegExpExecArray | null;
  MARKER.lastIndex = 0;

  while ((m = MARKER.exec(text))) {
    const before = text.slice(last, m.index);
    last = m.index + m[0].length;
    const nums = m[1].split(",").map((n) => Number(n.trim()));
    const valid = [...new Set(nums.filter((n) => n >= 1 && n <= passages.length))];
    nums.filter((n) => n < 1 || n > passages.length).forEach((n) => invalid.add(n));

    // Adjacent markers ("... [1] [2]") attach to the same text.
    const prev = segments[segments.length - 1];
    if (!before.trim() && prev && prev.citations.length) {
      for (const n of valid) {
        if (!prev.citations.some((c) => c.source === n - 1)) {
          prev.citations.push({ source: n - 1, quote: bestLines(lastSentence(prev.text), passages[n - 1]) });
        }
      }
      continue;
    }
    // A marker covers the line it sits on. Earlier lines without their own marker stay uncited.
    const nl = before.trimEnd().lastIndexOf("\n");
    let cited = before;
    if (nl >= 0) {
      segments.push({ text: before.slice(0, nl + 1), citations: [] });
      cited = before.slice(nl + 1);
    }
    const sentence = lastSentence(cited);
    segments.push({
      text: cited,
      citations: valid.map((n) => ({ source: n - 1, quote: bestLines(sentence, passages[n - 1]) })),
    });
  }
  const tail = text.slice(last);
  if (tail) segments.push({ text: tail, citations: [] });

  // Figure check, per cited segment.
  let unverifiedCount = 0;
  for (const seg of segments) {
    if (!seg.citations.length) continue;
    const cited = seg.citations.map((c) => normaliseNumbers(passages[c.source])).join("\n");
    const missing = figures(lastSentence(seg.text)).filter(
      (f) => !new RegExp(`(?<![\\d.])${f.replace(".", "\\.")}(?![\\d]|\\.\\d)`).test(cited),
    );
    if (missing.length) {
      seg.unverified = missing;
      unverifiedCount++;
    }
  }

  // Figures stated without any citation cannot be traced to a document.
  const uncitedFigures = new Set<string>();
  for (const seg of segments) {
    if (seg.citations.length) continue;
    for (const f of figures(seg.text)) uncitedFigures.add(f);
  }

  // Merge neighbouring uncited segments.
  const merged: Segment[] = [];
  for (const s of segments) {
    const prev = merged[merged.length - 1];
    if (prev && !prev.citations.length && !s.citations.length) prev.text += s.text;
    else merged.push(s);
  }

  return {
    segments: merged,
    uncitedFigures: [...uncitedFigures],
    invalidCitations: [...invalid],
    citedCount: merged.filter((s) => s.citations.length).length,
    unverifiedCount,
  };
}
