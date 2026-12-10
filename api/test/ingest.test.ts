import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { chunkPages, toPassages } from "../src/ingest/chunk.js";
import { extract, htmlToLines, itemsToLines, parseCsvLine, removeRepeatedLines, type Page } from "../src/ingest/extract.js";

describe("itemsToLines", () => {
  it("joins words on one baseline and splits wide gaps into table cells", () => {
    const lines = itemsToLines([
      { str: "Late", x: 50, y: 700, width: 20, size: 10 },
      { str: "fee", x: 73, y: 700, width: 15, size: 10 },
      { str: "$250", x: 300, y: 700, width: 25, size: 10 },
      { str: "Within 30 days", x: 450, y: 700.5, width: 70, size: 10 },
      { str: "Plain sentence here.", x: 50, y: 680, width: 100, size: 10 },
    ]);
    expect(lines).toEqual([
      { text: "Late fee | $250 | Within 30 days", isTableRow: true },
      { text: "Plain sentence here.", isTableRow: false },
    ]);
  });
});

describe("removeRepeatedLines", () => {
  it("drops running headers and footers that differ only by page number", () => {
    const pages: Page[] = [1, 2, 3, 4].map((n) => ({
      page: n,
      lines: [
        { text: "ACME Lease Agreement", isTableRow: false },
        { text: `Unique content ${"abcd"[n - 1]}`, isTableRow: false },
        { text: `Page ${n} of 4`, isTableRow: false },
      ],
    }));
    const out = removeRepeatedLines(pages);
    expect(out[2].lines.map((l) => l.text)).toEqual(["Unique content c"]);
  });
});

describe("chunkPages", () => {
  it("repeats the table header when a long table is split", () => {
    const rows = Array.from({ length: 120 }, (_, i) => ({ text: `Item ${i} | ${i * 10} USD | Category ${i % 5}`, isTableRow: true }));
    const chunks = chunkPages([{ page: 3, lines: [{ text: "Item | Price | Category", isTableRow: true }, ...rows] }]);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.content.startsWith("Item | Price | Category")).toBe(true);
    // every row survives exactly once
    const all = chunks.flatMap((c) => c.content.split("\n")).filter((l) => l.startsWith("Item ") && l !== "Item | Price | Category");
    expect(new Set(all).size).toBe(120);
    expect(chunks[0].pageStart).toBe(3);
  });

  it("keeps page ranges for chunks that span pages", () => {
    const long = "x".repeat(140); // short pages are merged
    const chunks = chunkPages([
      { page: 1, lines: [{ text: long, isTableRow: false }] },
      { page: 2, lines: [{ text: long, isTableRow: false }] },
      { page: 3, lines: [{ text: long, isTableRow: false }] },
    ]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ pageStart: 1, pageEnd: 3 });
  });

  it("starts a new chunk at a page break once the current chunk is reasonably sized", () => {
    const para = "y".repeat(500);
    const chunks = chunkPages([
      { page: 1, lines: [{ text: para, isTableRow: false }] },
      { page: 2, lines: [{ text: para, isTableRow: false }] },
    ]);
    expect(chunks.map((c) => [c.pageStart, c.pageEnd])).toEqual([[1, 1], [2, 2]]);
  });

  it("splits passages for citations at line boundaries", () => {
    const passages = toPassages(Array.from({ length: 20 }, (_, i) => `line ${i} ${"y".repeat(50)}`).join("\n"));
    expect(passages.length).toBeGreaterThan(2);
    expect(passages.every((p) => p.length <= 400)).toBe(true);
  });
});

describe("formats", () => {
  it("parses quoted CSV cells", () => {
    expect(parseCsvLine('a,"b, c","say ""hi"""')).toEqual(["a", "b, c", 'say "hi"']);
  });

  it("keeps DOCX tables as rows", () => {
    const lines = htmlToLines("<h2>Fees</h2><table><tr><td>Plan</td><td>Price</td></tr><tr><td>Pro</td><td>&amp;10</td></tr></table><p>End.</p>");
    expect(lines.map((l) => l.text)).toEqual(["## Fees", "Plan | Price", "Pro | &10", "End."]);
  });

  it("extracts a real PDF with a table and page numbers", async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const p1 = pdf.addPage([600, 800]);
    p1.drawText("Service Agreement", { x: 50, y: 750, size: 18, font });
    p1.drawText("Service", { x: 50, y: 700, size: 11, font });
    p1.drawText("Monthly fee", { x: 250, y: 700, size: 11, font });
    p1.drawText("Gold support", { x: 50, y: 680, size: 11, font });
    p1.drawText("$1,200", { x: 250, y: 680, size: 11, font });
    const p2 = pdf.addPage([600, 800]);
    p2.drawText("Termination requires 90 days written notice.", { x: 50, y: 750, size: 11, font });
    const out = await extract(Buffer.from(await pdf.save()), "agreement.pdf", "application/pdf");
    expect(out.pageCount).toBe(2);
    expect(out.pages[0].lines.map((l) => l.text)).toContain("Gold support | $1,200");
    expect(out.pages[1].lines[0].text).toBe("Termination requires 90 days written notice.");
  });

  it("rejects a PDF with no text as scanned", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    await expect(extract(Buffer.from(await pdf.save()), "scan.pdf", "application/pdf")).rejects.toThrow(/scanned/);
  });
});
