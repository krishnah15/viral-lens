import type { StoredAnswer } from "../routes/chat.js";

/**
 * Removes everything taken from a deleted document out of a stored answer.
 *
 * - If the answer cited the document, the whole answer is redacted: its wording was
 *   derived from the deleted text, so keeping it would keep the document's content.
 * - Otherwise the document was only among the retrieved passages: those passages are
 *   removed and the remaining citations are renumbered.
 */
export function scrubAnswer(answer: StoredAnswer, documentId: string): { answer: StoredAnswer; redacted: boolean } {
  const removed = new Set(answer.sources.flatMap((s, i) => (s.documentId === documentId ? [i] : [])));
  if (removed.size === 0) return { answer, redacted: false };

  const cited = answer.segments.some((seg) => seg.citations.some((c) => removed.has(c.source)));
  if (cited) {
    return { answer: { status: "redacted", segments: [], sources: [] }, redacted: true };
  }

  const remap = new Map<number, number>();
  const sources = answer.sources.filter((_, i) => {
    if (removed.has(i)) return false;
    remap.set(i, remap.size);
    return true;
  });
  const segments = answer.segments.map((seg) => ({
    ...seg,
    citations: seg.citations.map((c) => ({ ...c, source: remap.get(c.source)! })),
  }));
  return { answer: { ...answer, sources, segments }, redacted: false };
}
