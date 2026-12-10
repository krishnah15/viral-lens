import { query, toVector } from "./db.js";
import { embedQuery } from "./lib/embeddings.js";

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  versionId: string;
  documentName: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  content: string;
  similarity: number;
  keywordRank: number | null;
}

const CANDIDATES = 40;
const FINAL = 8;
const RRF_K = 60;
/** Below this cosine similarity a chunk only counts if it also matched by keyword. */
// Calibrated for bge-small: unrelated text scores ~0.3-0.45, relevant passages ~0.55+.
const MIN_SIMILARITY = 0.4;

/**
 * Hybrid search over the user's current document versions.
 *
 * Two retrievers run in parallel: vector similarity (meaning) and Postgres full-text
 * search (exact terms such as clause numbers, product codes, names). Results are fused
 * with reciprocal rank fusion. Every query is filtered by user id and by the document's
 * current version, so other users' data and superseded versions can never be returned.
 */
export async function retrieve(
  userId: string,
  question: string,
  documentIds: string[] | null,
): Promise<RetrievedChunk[]> {
  const vector = await embedQuery(question);
  const scope = documentIds && documentIds.length ? documentIds : null;

  const base = `
    FROM chunks c
    JOIN documents d ON d.id = c.document_id AND d.current_version_id = c.version_id
    JOIN document_versions v ON v.id = c.version_id
    WHERE c.user_id = $1 AND d.user_id = $1 AND v.status = 'ready'
      AND ($2::uuid[] IS NULL OR c.document_id = ANY($2::uuid[]))`;
  const cols = `c.id AS "chunkId", c.document_id AS "documentId", c.version_id AS "versionId",
    d.name AS "documentName", v.version, c.page_start AS "pageStart", c.page_end AS "pageEnd", c.content`;

  const [semantic, keyword] = await Promise.all([
    query(
      `SELECT ${cols}, 1 - (c.embedding <=> $3::vector) AS similarity ${base}
       ORDER BY c.embedding <=> $3::vector LIMIT ${CANDIDATES}`,
      [userId, scope, toVector(vector)],
    ),
    query(
      // "Any of the words" semantics: plainto_tsquery ANDs terms, which misses most natural questions.
      `WITH kw AS (SELECT replace(plainto_tsquery('english', $3)::text, '&', '|')::tsquery AS q)
       SELECT ${cols}, 1 - (c.embedding <=> $4::vector) AS similarity, ts_rank_cd(c.tsv, kw.q) AS rank
       ${base.replace("WHERE", "CROSS JOIN kw WHERE")}
         AND kw.q::text <> '' AND c.tsv @@ kw.q
       ORDER BY rank DESC LIMIT ${CANDIDATES}`,
      [userId, scope, question, toVector(vector)],
    ),
  ]);

  const fused = new Map<string, RetrievedChunk & { score: number }>();
  semantic.rows.forEach((r: any, i: number) => {
    if (r.similarity < MIN_SIMILARITY) return;
    fused.set(r.chunkId, { ...r, keywordRank: null, score: 1 / (RRF_K + i + 1) });
  });
  keyword.rows.forEach((r: any, i: number) => {
    const existing = fused.get(r.chunkId);
    const add = 1 / (RRF_K + i + 1);
    if (existing) {
      existing.score += add;
      existing.keywordRank = i + 1;
    } else fused.set(r.chunkId, { ...r, keywordRank: i + 1, score: add });
  });

  return [...fused.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, FINAL)
    .map(({ score: _score, ...rest }) => ({ ...rest, similarity: Number(rest.similarity) }));
}
