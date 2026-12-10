import { describe, expect, it } from "vitest";
import { scrubAnswer } from "../src/lib/scrub.js";
import type { StoredAnswer } from "../src/routes/chat.js";

const src = (documentId: string) => ({ documentId, versionId: "v", documentName: documentId, version: 1, pageStart: 1, pageEnd: 1, content: `text of ${documentId}` });

describe("scrubAnswer", () => {
  it("redacts an answer that cited the deleted document", () => {
    const a: StoredAnswer = { status: "answered", sources: [src("A"), src("B")], segments: [{ text: "x", citations: [{ source: 0, quote: "q" }] }] };
    expect(scrubAnswer(a, "A")).toEqual({ answer: { status: "redacted", segments: [], sources: [] }, redacted: true });
  });

  it("only removes passages of a document that was retrieved but not cited, renumbering citations", () => {
    const a: StoredAnswer = { status: "answered", sources: [src("A"), src("B")], segments: [{ text: "x", citations: [{ source: 1, quote: "q" }] }] };
    const { answer, redacted } = scrubAnswer(a, "A");
    expect(redacted).toBe(false);
    expect(answer.sources.map((s) => s.documentId)).toEqual(["B"]);
    expect(answer.segments[0].citations[0].source).toBe(0);
    expect(JSON.stringify(answer)).not.toContain("text of A");
  });
});
