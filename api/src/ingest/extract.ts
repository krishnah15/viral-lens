import mammoth from "mammoth";

/** One visual line of text. Table rows keep their cells, joined with " | ". */
export interface Line {
  text: string;
  isTableRow: boolean;
}

export interface Page {
  /** 1-based page number, or null for formats without pages (DOCX, text). */
  page: number | null;
  lines: Line[];
}

export interface Extracted {
  pages: Page[];
  pageCount: number | null;
  warnings: string[];
}

export class ExtractionError extends Error {}

export const SUPPORTED_TYPES: Record<string, string> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
};

export function detectKind(filename: string, mime: string): "pdf" | "docx" | "txt" | "md" | "csv" | null {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (ext === "pdf" || mime === "application/pdf") return "pdf";
  if (ext === "docx") return "docx";
  if (ext === "md" || ext === "markdown") return "md";
  if (ext === "csv") return "csv";
  if (ext === "txt" || mime.startsWith("text/")) return "txt";
  return null;
}

export async function extract(buffer: Buffer, filename: string, mime: string): Promise<Extracted> {
  const kind = detectKind(filename, mime);
  switch (kind) {
    case "pdf":
      return extractPdf(buffer);
    case "docx":
      return extractDocx(buffer);
    case "csv":
      return extractCsv(buffer.toString("utf8"));
    case "txt":
    case "md":
      return extractText(buffer.toString("utf8"));
    default:
      throw new ExtractionError("Unsupported file type. Upload a PDF, DOCX, TXT, MD or CSV file.");
  }
}

// ---------------------------------------------------------------- PDF

interface PdfItem {
  str: string;
  x: number;
  y: number;
  width: number;
  size: number;
}

/**
 * Rebuilds lines from positioned text items. Items are grouped into lines by their
 * baseline, then joined left to right. A horizontal gap much wider than a word space
 * is treated as a column break, which is what keeps table rows readable
 * ("Fee | Amount | Due date") instead of being run together.
 */
export function itemsToLines(items: PdfItem[]): Line[] {
  const sorted = items
    // pdf.js emits explicit whitespace items that span column gaps; drop them and measure real gaps.
    .filter((i) => i.str.trim().length > 0)
    .sort((a, b) => b.y - a.y || a.x - b.x);

  const rows: PdfItem[][] = [];
  for (const item of sorted) {
    const row = rows[rows.length - 1];
    const tolerance = Math.max(2, item.size * 0.5);
    if (row && Math.abs(row[0].y - item.y) <= tolerance) row.push(item);
    else rows.push([item]);
  }

  const lines: Line[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    const cells: string[] = [];
    let current = "";
    let prev: PdfItem | null = null;
    for (const item of row) {
      if (prev) {
        const gap = item.x - (prev.x + prev.width);
        const size = Math.max(prev.size, item.size, 1);
        if (gap > size * 1.6) {
          cells.push(current);
          current = "";
        } else if (gap > size * 0.12 && !current.endsWith(" ") && !item.str.startsWith(" ")) {
          current += " ";
        }
      }
      current += item.str;
      prev = item;
    }
    cells.push(current);
    const clean = cells.map((c) => c.replace(/\s+/g, " ").trim()).filter(Boolean);
    if (clean.length === 0) continue;
    lines.push({ text: clean.join(" | "), isTableRow: clean.length >= 2 });
  }
  return lines;
}

async function extractPdf(buffer: Buffer): Promise<Extracted> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (err: any) {
    if (err?.name === "PasswordException") {
      throw new ExtractionError("This PDF is password-protected. Remove the password and upload it again.");
    }
    throw new ExtractionError("This file could not be read as a PDF.");
  }

  const pages: Page[] = [];
  let emptyPages = 0;
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    const items: PdfItem[] = [];
    for (const raw of content.items as any[]) {
      if (typeof raw.str !== "string") continue;
      const t = raw.transform as number[];
      items.push({
        str: raw.str,
        x: t[4],
        y: t[5],
        width: raw.width ?? 0,
        size: Math.hypot(t[2], t[3]) || raw.height || 10,
      });
    }
    const lines = itemsToLines(items);
    if (lines.length === 0) emptyPages++;
    pages.push({ page: n, lines });
    page.cleanup();
  }
  await task.destroy();

  const warnings: string[] = [];
  const textPages = pages.length - emptyPages;
  if (textPages === 0) {
    throw new ExtractionError(
      "No text could be found in this PDF. It looks like a scanned image; scanned documents are not supported yet.",
    );
  }
  if (emptyPages > 0) {
    warnings.push(
      `${emptyPages} of ${pages.length} pages have no selectable text (probably scanned images) and cannot be searched.`,
    );
  }

  return { pages: removeRepeatedLines(pages), pageCount: pages.length, warnings };
}

/**
 * Drops running headers and footers: lines that repeat (ignoring numbers) on most pages.
 * They add noise to every chunk and make unrelated pages look similar.
 */
export function removeRepeatedLines(pages: Page[]): Page[] {
  if (pages.length < 4) return pages;
  const norm = (s: string) => s.toLowerCase().replace(/\d+/g, "#").trim();
  const counts = new Map<string, number>();
  for (const p of pages) {
    const seen = new Set(p.lines.map((l) => norm(l.text)));
    for (const key of seen) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const threshold = Math.ceil(pages.length * 0.6);
  const repeated = new Set([...counts].filter(([k, c]) => c >= threshold && k.length < 120).map(([k]) => k));
  if (repeated.size === 0) return pages;
  return pages.map((p) => ({ ...p, lines: p.lines.filter((l) => !repeated.has(norm(l.text))) }));
}

// ---------------------------------------------------------------- DOCX

async function extractDocx(buffer: Buffer): Promise<Extracted> {
  let html: string;
  try {
    ({ value: html } = await mammoth.convertToHtml({ buffer }));
  } catch {
    throw new ExtractionError("This file could not be read as a Word document.");
  }
  const lines = htmlToLines(html);
  if (lines.length === 0) throw new ExtractionError("This document has no text.");
  return { pages: [{ page: null, lines }], pageCount: null, warnings: [] };
}

const decode = (s: string) =>
  s
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

/** Converts mammoth's simple HTML into lines, keeping table rows as "a | b | c". */
export function htmlToLines(html: string): Line[] {
  const lines: Line[] = [];
  const blockRe = /<table[\s\S]*?<\/table>|<(h[1-6]|p|li)[^>]*>([\s\S]*?)<\/\1>/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(html))) {
    if (m[0].startsWith("<table")) {
      const rows = m[0].match(/<tr[\s\S]*?<\/tr>/g) ?? [];
      for (const row of rows) {
        const cells = (row.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/g) ?? []).map(decode);
        if (cells.some(Boolean)) lines.push({ text: cells.join(" | "), isTableRow: true });
      }
    } else {
      const text = decode(m[2]);
      if (!text) continue;
      const prefix = m[1].startsWith("h") ? "#".repeat(Number(m[1][1])) + " " : m[1] === "li" ? "- " : "";
      lines.push({ text: prefix + text, isTableRow: false });
    }
  }
  return lines;
}

// ---------------------------------------------------------------- Text / CSV

function extractText(text: string): Extracted {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((t) => t.trimEnd())
    .filter((t) => t.trim().length > 0)
    .map((t) => ({ text: t, isTableRow: /^\s*\|.*\|\s*$/.test(t) }));
  if (lines.length === 0) throw new ExtractionError("This file is empty.");
  return { pages: [{ page: null, lines }], pageCount: null, warnings: [] };
}

export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

function extractCsv(text: string): Extracted {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => ({ text: parseCsvLine(l).join(" | "), isTableRow: true }));
  if (lines.length === 0) throw new ExtractionError("This file is empty.");
  return { pages: [{ page: null, lines }], pageCount: null, warnings: [] };
}
