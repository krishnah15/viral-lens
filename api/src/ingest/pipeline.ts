import { query, toVector, withTransaction } from "../db.js";
import { embedPassages } from "../lib/embeddings.js";
import { documentOverview } from "../lib/llm.js";
import { chunkPages } from "./chunk.js";
import { extract, ExtractionError } from "./extract.js";

export interface IngestJob {
  versionId: string;
  documentId: string;
  userId: string;
  documentName: string;
  filename: string;
  mimeType: string;
  buffer: Buffer;
}

const MAX_CHUNKS = 5000;
const CONCURRENCY = 2;

/**
 * Small in-process queue. The uploaded file only lives in memory until it has been
 * processed: we keep the extracted text, never the original file.
 */
const queue: IngestJob[] = [];
let running = 0;

export function enqueue(job: IngestJob) {
  queue.push(job);
  pump();
}

function pump() {
  while (running < CONCURRENCY && queue.length) {
    const job = queue.shift()!;
    running++;
    ingest(job)
      .catch((err) => console.error("ingest crashed:", err))
      .finally(() => {
        running--;
        pump();
      });
  }
}

async function fail(versionId: string, message: string) {
  await query("UPDATE document_versions SET status = 'failed', error = $2 WHERE id = $1 AND status = 'processing'", [
    versionId,
    message,
  ]);
}

async function stillWanted(versionId: string): Promise<boolean> {
  const { rows } = await query("SELECT 1 FROM document_versions WHERE id = $1 AND status = 'processing'", [versionId]);
  return rows.length > 0;
}

export async function ingest(job: IngestJob) {
  const started = Date.now();
  try {
    const extracted = await extract(job.buffer, job.filename, job.mimeType);
    job.buffer = Buffer.alloc(0); // drop the original as soon as we have the text

    const chunks = chunkPages(extracted.pages);
    if (chunks.length === 0) throw new ExtractionError("No readable text was found in this file.");
    if (chunks.length > MAX_CHUNKS) {
      throw new ExtractionError("This document is too large. Split it into smaller files and upload them separately.");
    }

    // Embed with the document name and page in the text, so questions that name the
    // document match. The stored chunk stays the raw passage.
    const embeddings = await embedPassages(
      chunks.map((c) => `${job.documentName}${c.pageStart != null ? ` (page ${c.pageStart})` : ""}\n${c.content}`),
    );

    // The user may have deleted the document while we were working.
    if (!(await stillWanted(job.versionId))) return;

    const fullText = extracted.pages.map((p) => p.lines.map((l) => l.text).join("\n")).join("\n\n");
    const overview = await documentOverview(job.documentName, fullText);

    await withTransaction(async (db) => {
      const { rows } = await db.query(
        "SELECT id FROM document_versions WHERE id = $1 AND status = 'processing' FOR UPDATE",
        [job.versionId],
      );
      if (!rows[0]) return; // deleted meanwhile

      const BATCH = 200;
      for (let i = 0; i < chunks.length; i += BATCH) {
        const values: unknown[] = [];
        const tuples: string[] = [];
        chunks.slice(i, i + BATCH).forEach((c, j) => {
          const n = values.length;
          tuples.push(`($${n + 1}, $${n + 2}, $${n + 3}, $${n + 4}, $${n + 5}, $${n + 6}, $${n + 7}, $${n + 8}::vector)`);
          values.push(
            job.userId,
            job.documentId,
            job.versionId,
            i + j,
            c.pageStart,
            c.pageEnd,
            c.content,
            toVector(embeddings[i + j]),
          );
        });
        await db.query(
          `INSERT INTO chunks (user_id, document_id, version_id, chunk_index, page_start, page_end, content, embedding)
           VALUES ${tuples.join(",")}`,
          values,
        );
      }

      await db.query(
        `UPDATE document_versions
            SET status = 'ready', page_count = $2, chunk_count = $3, warnings = $4, overview = $5
          WHERE id = $1`,
        [job.versionId, extracted.pageCount, chunks.length, JSON.stringify(extracted.warnings), overview],
      );

      // Point the document at this version and drop the old version's text in the same
      // transaction: there is no moment where answers can come from the old version.
      const { rows: doc } = await db.query("SELECT current_version_id FROM documents WHERE id = $1 FOR UPDATE", [
        job.documentId,
      ]);
      const previous = doc[0]?.current_version_id as string | null;
      if (previous) {
        // Two uploads can finish out of order: never let an older upload replace a newer one.
        const { rows: cmp } = await db.query(
          "SELECT (SELECT version FROM document_versions WHERE id = $1) > (SELECT version FROM document_versions WHERE id = $2) AS newer",
          [previous, job.versionId],
        );
        if (cmp[0]?.newer) {
          await db.query("DELETE FROM chunks WHERE version_id = $1", [job.versionId]);
          await db.query("UPDATE document_versions SET status = 'superseded', overview = NULL WHERE id = $1", [job.versionId]);
          return;
        }
      }
      await db.query("UPDATE documents SET current_version_id = $2, updated_at = now() WHERE id = $1", [
        job.documentId,
        job.versionId,
      ]);
      if (previous && previous !== job.versionId) {
        await db.query("DELETE FROM chunks WHERE version_id = $1", [previous]);
        await db.query("UPDATE document_versions SET status = 'superseded', overview = NULL WHERE id = $1", [previous]);
      }
    });
    console.log(`ingested version ${job.versionId}: ${chunks.length} chunks in ${Date.now() - started}ms`);
  } catch (err) {
    if (err instanceof ExtractionError) await fail(job.versionId, err.message);
    else {
      console.error("ingest failed:", err instanceof Error ? err.message : err);
      await fail(job.versionId, "Processing failed. Please try uploading the file again.");
    }
  }
}

/** Uploads that were mid-processing when the server stopped cannot be resumed (the file is not kept). */
export async function failInterruptedJobs() {
  await query(
    "UPDATE document_versions SET status = 'failed', error = 'Processing was interrupted. Please upload the file again.' WHERE status = 'processing'",
  );
}
