import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { config } from "../config.js";
import { query, withTransaction } from "../db.js";
import { detectKind } from "../ingest/extract.js";
import { enqueue } from "../ingest/pipeline.js";
import { HttpError } from "../lib/http.js";
import { scrubAnswer } from "../lib/scrub.js";
import type { StoredAnswer } from "./chat.js";

export const documentsRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(), // files are never written to disk
  limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
});

// Browsers send multipart filenames as latin1; recover UTF-8 names like "Résumé.pdf".
const fixName = (name: string) => Buffer.from(name, "latin1").toString("utf8").normalize("NFC").slice(0, 200);

const Id = z.string().uuid();

function requireFile(file: Express.Multer.File | undefined) {
  if (!file) throw new HttpError(400, "Choose a file to upload.");
  const filename = fixName(file.originalname);
  if (!detectKind(filename, file.mimetype)) {
    throw new HttpError(400, "Unsupported file type. Upload a PDF, DOCX, TXT, MD or CSV file.");
  }
  if (file.size === 0) throw new HttpError(400, "This file is empty.");
  return { filename, mimeType: file.mimetype, buffer: file.buffer, size: file.size };
}

/** Creates a new version row for a document and queues it for processing. */
async function addVersion(userId: string, documentId: string, documentName: string, f: ReturnType<typeof requireFile>) {
  const { rows } = await query<{ id: string; version: number }>(
    `INSERT INTO document_versions (document_id, user_id, version, filename, mime_type, size_bytes, status)
     VALUES ($1, $2, (SELECT COALESCE(MAX(version), 0) + 1 FROM document_versions WHERE document_id = $1), $3, $4, $5, 'processing')
     RETURNING id, version`,
    [documentId, userId, f.filename, f.mimeType, f.size],
  );
  enqueue({
    versionId: rows[0].id,
    documentId,
    userId,
    documentName,
    filename: f.filename,
    mimeType: f.mimeType,
    buffer: f.buffer,
  });
  return rows[0];
}

const LIST_SQL = `
  SELECT d.id, d.name, d.created_at AS "createdAt", d.updated_at AS "updatedAt",
         cur.version AS "currentVersion", cur.page_count AS "pageCount", cur.chunk_count AS "chunkCount",
         cur.warnings, cur.overview,
         lat.id AS "latestVersionId", lat.version AS "latestVersion", lat.status AS "latestStatus",
         lat.error AS "latestError", lat.filename AS "latestFilename"
    FROM documents d
    LEFT JOIN document_versions cur ON cur.id = d.current_version_id
    LEFT JOIN LATERAL (
      SELECT * FROM document_versions v WHERE v.document_id = d.id ORDER BY v.version DESC LIMIT 1
    ) lat ON true
   WHERE d.user_id = $1`;

documentsRouter.get("/", async (req, res) => {
  const { rows } = await query(`${LIST_SQL} ORDER BY d.updated_at DESC`, [req.userId]);
  res.json({ documents: rows });
});

documentsRouter.get("/:id", async (req, res) => {
  const id = Id.parse(req.params.id);
  const { rows } = await query(`${LIST_SQL} AND d.id = $2`, [req.userId, id]);
  if (!rows[0]) throw new HttpError(404, "Document not found.");
  const { rows: versions } = await query(
    `SELECT id, version, filename, size_bytes AS "sizeBytes", status, error, created_at AS "createdAt"
       FROM document_versions WHERE document_id = $1 AND user_id = $2 ORDER BY version DESC`,
    [id, req.userId],
  );
  res.json({ document: { ...rows[0], versions } });
});

/**
 * Upload. If a document with the same name exists, the client must say whether this
 * is a new version of it (mode=replace) or a separate document (mode=new). Guessing
 * wrong either way is bad: silently replacing loses a document, silently keeping both
 * lets answers come from the outdated one.
 */
documentsRouter.post("/", upload.single("file"), async (req, res) => {
  const f = requireFile(req.file);
  const mode = z.enum(["auto", "new", "replace"]).default("auto").parse(req.body?.mode || undefined);

  const { rows: same } = await query<{ id: string; name: string }>(
    "SELECT id, name FROM documents WHERE user_id = $1 AND lower(name) = lower($2) ORDER BY updated_at DESC LIMIT 1",
    [req.userId, f.filename],
  );

  if (same[0] && mode === "auto") {
    throw new HttpError(409, "A document with this name already exists.", "DUPLICATE_NAME", { existing: same[0] });
  }
  if (same[0] && mode === "replace") {
    const v = await addVersion(req.userId!, same[0].id, same[0].name, f);
    res.status(202).json({ documentId: same[0].id, versionId: v.id, version: v.version });
    return;
  }

  let name = f.filename;
  if (same[0]) {
    // Keep both: give the new one a distinct name so citations are unambiguous.
    const { rows } = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM documents WHERE user_id = $1 AND lower(name) LIKE lower($2) || '%'",
      [req.userId, f.filename.replace(/\.[^.]+$/, "")],
    );
    const dot = f.filename.lastIndexOf(".");
    name = dot > 0 ? `${f.filename.slice(0, dot)} (${rows[0].n + 1})${f.filename.slice(dot)}` : `${f.filename} (${rows[0].n + 1})`;
  }
  const { rows } = await query<{ id: string }>("INSERT INTO documents (user_id, name) VALUES ($1, $2) RETURNING id", [
    req.userId,
    name,
  ]);
  const v = await addVersion(req.userId!, rows[0].id, name, f);
  res.status(202).json({ documentId: rows[0].id, versionId: v.id, version: v.version });
});

/** Upload a newer version of an existing document. Answers switch to it once it is processed. */
documentsRouter.post("/:id/versions", upload.single("file"), async (req, res) => {
  const id = Id.parse(req.params.id);
  const f = requireFile(req.file);
  const { rows } = await query<{ id: string; name: string }>("SELECT id, name FROM documents WHERE id = $1 AND user_id = $2", [
    id,
    req.userId,
  ]);
  if (!rows[0]) throw new HttpError(404, "Document not found.");
  const v = await addVersion(req.userId!, id, rows[0].name, f);
  res.status(202).json({ documentId: id, versionId: v.id, version: v.version });
});

/**
 * Hard delete. Removes the document, every version, every chunk and embedding, and
 * redacts past answers that quoted it, so nothing taken from it remains.
 */
documentsRouter.delete("/:id", async (req, res) => {
  const id = Id.parse(req.params.id);
  const redacted = await withTransaction(async (db) => {
    const { rowCount } = await db.query("DELETE FROM documents WHERE id = $1 AND user_id = $2", [id, req.userId]);
    if (!rowCount) throw new HttpError(404, "Document not found.");
    const { rows: affected } = await db.query<{ id: string; answer: StoredAnswer }>(
      `SELECT id, answer FROM messages
        WHERE user_id = $1 AND role = 'assistant' AND answer->'sources' @> $2::jsonb FOR UPDATE`,
      [req.userId, JSON.stringify([{ documentId: id }])],
    );
    let redactedCount = 0;
    for (const m of affected) {
      const { answer, redacted } = scrubAnswer(m.answer, id);
      if (redacted) redactedCount++;
      await db.query(
        `UPDATE messages SET answer = $2${redacted ? ", content = ''" : ""} WHERE id = $1`,
        [m.id, answer],
      );
    }
    await db.query(
      "UPDATE conversations SET document_ids = array_remove(document_ids, $2::uuid) WHERE user_id = $1 AND $2::uuid = ANY(document_ids)",
      [req.userId, id],
    );
    return redactedCount;
  });
  res.json({ ok: true, redactedAnswers: redacted });
});
