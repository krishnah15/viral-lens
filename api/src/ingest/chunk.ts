import type { Line, Page } from "./extract.js";

export interface Chunk {
  content: string;
  pageStart: number | null;
  pageEnd: number | null;
}

const TARGET = 1400; // characters, roughly 350 tokens
const MAX = 2200;

interface Block {
  kind: "text" | "table";
  lines: string[];
  page: number | null;
}

/** Groups lines into blocks: consecutive table rows form one table block. */
function toBlocks(pages: Page[]): Block[] {
  const blocks: Block[] = [];
  for (const p of pages) {
    let cur: Block | null = null;
    for (const line of p.lines as Line[]) {
      const kind = line.isTableRow ? "table" : "text";
      if (!cur || cur.kind !== kind) {
        cur = { kind, lines: [], page: p.page };
        blocks.push(cur);
      }
      cur.lines.push(line.text);
    }
  }
  return blocks;
}

/** Splits a long table into pieces, repeating the header row so every piece is understandable on its own. */
function splitTable(block: Block): Block[] {
  const [header, ...rows] = block.lines;
  const pieces: Block[] = [];
  let cur: string[] = [header];
  let size = header.length;
  for (const row of rows) {
    if (size + row.length > MAX && cur.length > 1) {
      pieces.push({ ...block, lines: cur });
      cur = [header];
      size = header.length;
    }
    cur.push(row);
    size += row.length + 1;
  }
  pieces.push({ ...block, lines: cur });
  return pieces;
}

/** Splits long prose by line, and very long lines by sentence. */
function splitText(block: Block): Block[] {
  const pieces: Block[] = [];
  let cur: string[] = [];
  let size = 0;
  const flush = () => {
    if (cur.length) pieces.push({ ...block, lines: cur });
    cur = [];
    size = 0;
  };
  for (const line of block.lines) {
    const parts = line.length > MAX ? line.match(/[^.!?]+[.!?]+\s*|[^.!?]+$/g) ?? [line] : [line];
    for (const part of parts) {
      if (size + part.length > TARGET && cur.length) flush();
      cur.push(part.trim());
      size += part.length + 1;
    }
  }
  flush();
  return pieces;
}

const blockSize = (b: Block) => b.lines.reduce((n, l) => n + l.length + 1, 0);

/**
 * Packs blocks into chunks of about TARGET characters. Tables are never cut in the
 * middle of a row, and a table that has to be split repeats its header. One line of
 * prose overlaps into the next chunk so a sentence that spans a boundary is still found.
 */
export function chunkPages(pages: Page[]): Chunk[] {
  const blocks = toBlocks(pages).flatMap((b) =>
    blockSize(b) <= MAX ? [b] : b.kind === "table" ? splitTable(b) : splitText(b),
  );

  const chunks: Chunk[] = [];
  let lines: string[] = [];
  let size = 0;
  let pageStart: number | null = null;
  let pageEnd: number | null = null;
  let lastKind: Block["kind"] | null = null;
  let fresh = 0; // lines added since the last flush (not counting the carried-over overlap)

  const flush = (carry: boolean) => {
    const content = lines.join("\n").trim();
    if (content) chunks.push({ content, pageStart, pageEnd });
    const tail = carry && lastKind === "text" ? lines[lines.length - 1] : undefined;
    lines = tail && tail.length < 300 ? [tail] : [];
    size = lines.reduce((n, l) => n + l.length + 1, 0);
    pageStart = lines.length ? pageEnd : null;
    fresh = 0;
  };

  for (const b of blocks) {
    const bs = blockSize(b);
    // Prefer page boundaries for chunk boundaries, so citations point at the right page.
    const newPage = b.page !== pageEnd && pageEnd !== null;
    if (fresh > 0 && newPage && size >= TARGET / 3) flush(false);
    else if (fresh > 0 && size + bs > TARGET) flush(!newPage);
    if (pageStart === null) pageStart = b.page;
    pageEnd = b.page;
    if (b.kind === "table" && lines.length) lines.push(""); // blank line before a table
    lines.push(...b.lines);
    size += bs;
    fresh += b.lines.length;
    lastKind = b.kind;
  }
  const content = lines.join("\n").trim();
  if (content && fresh > 0) chunks.push({ content, pageStart, pageEnd });
  return chunks;
}

/**
 * Splits a chunk into small passages for Claude's search_result blocks. Citations point
 * at whole passages, so smaller passages make citations more precise.
 */
export function toPassages(content: string, maxLen = 400): string[] {
  const out: string[] = [];
  let cur = "";
  for (const line of content.split("\n")) {
    if (!line.trim()) continue;
    if (cur && cur.length + line.length + 1 > maxLen) {
      out.push(cur);
      cur = "";
    }
    cur = cur ? `${cur}\n${line}` : line;
  }
  if (cur) out.push(cur);
  return out;
}
