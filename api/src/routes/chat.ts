import { Router, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { query } from "../db.js";
import { HttpError } from "../lib/http.js";
import { answerQuestion, describeLlmError, standaloneQuery, type HistoryTurn, type Segment } from "../lib/llm.js";
import { retrieve, type RetrievedChunk } from "../retrieval.js";

export const chatRouter = Router();

const Id = z.string().uuid();

/** What is stored with each assistant message, and sent to the client. */
export interface StoredSource {
  documentId: string;
  versionId: string;
  documentName: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  content: string;
}

export interface StoredAnswer {
  status: "answered" | "unsupported" | "not_found" | "no_documents" | "error" | "redacted";
  segments: Segment[];
  sources: StoredSource[];
  searchQuery?: string;
  checks?: { invalidCitations: number[]; unverifiedSentences: number; uncitedFigures: string[] };
}

const toStored = (c: RetrievedChunk): StoredSource => ({
  documentId: c.documentId,
  versionId: c.versionId,
  documentName: c.documentName,
  version: c.version,
  pageStart: c.pageStart,
  pageEnd: c.pageEnd,
  content: c.content,
});

async function getConversation(userId: string, id: string) {
  const { rows } = await query(
    `SELECT id, title, document_ids AS "documentIds", created_at AS "createdAt", updated_at AS "updatedAt"
       FROM conversations WHERE id = $1 AND user_id = $2`,
    [id, userId],
  );
  if (!rows[0]) throw new HttpError(404, "Conversation not found.");
  return rows[0];
}

chatRouter.get("/", async (req, res) => {
  const { rows } = await query(
    `SELECT id, title, document_ids AS "documentIds", updated_at AS "updatedAt"
       FROM conversations WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 200`,
    [req.userId],
  );
  res.json({ conversations: rows });
});

const ConversationBody = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  documentIds: z.array(Id).max(200).nullable().optional(),
});

async function ownedDocumentIds(userId: string, ids: string[] | null | undefined) {
  if (!ids || ids.length === 0) return null;
  const { rows } = await query<{ id: string }>("SELECT id FROM documents WHERE user_id = $1 AND id = ANY($2::uuid[])", [
    userId,
    ids,
  ]);
  // Nothing the user owns selected means "search everything", never "search nothing".
  return rows.length ? rows.map((r) => r.id) : null;
}

chatRouter.post("/", async (req, res) => {
  const body = ConversationBody.parse(req.body ?? {});
  const docs = await ownedDocumentIds(req.userId!, body.documentIds);
  const { rows } = await query(
    `INSERT INTO conversations (user_id, title, document_ids) VALUES ($1, $2, $3)
     RETURNING id, title, document_ids AS "documentIds", updated_at AS "updatedAt"`,
    [req.userId, body.title ?? "New chat", docs],
  );
  res.status(201).json({ conversation: rows[0] });
});

chatRouter.patch("/:id", async (req, res) => {
  const id = Id.parse(req.params.id);
  const body = ConversationBody.parse(req.body ?? {});
  await getConversation(req.userId!, id);
  if (body.title !== undefined) {
    await query("UPDATE conversations SET title = $3 WHERE id = $1 AND user_id = $2", [id, req.userId, body.title]);
  }
  if (body.documentIds !== undefined) {
    const docs = await ownedDocumentIds(req.userId!, body.documentIds);
    await query("UPDATE conversations SET document_ids = $3 WHERE id = $1 AND user_id = $2", [id, req.userId, docs]);
  }
  res.json({ conversation: await getConversation(req.userId!, id) });
});

chatRouter.delete("/:id", async (req, res) => {
  const id = Id.parse(req.params.id);
  const { rowCount } = await query("DELETE FROM conversations WHERE id = $1 AND user_id = $2", [id, req.userId]);
  if (!rowCount) throw new HttpError(404, "Conversation not found.");
  res.json({ ok: true });
});

chatRouter.get("/:id", async (req, res) => {
  const id = Id.parse(req.params.id);
  const conversation = await getConversation(req.userId!, id);
  const { rows: messages } = await query(
    `SELECT id, role, content, answer, created_at AS "createdAt"
       FROM messages WHERE conversation_id = $1 AND user_id = $2 ORDER BY created_at`,
    [id, req.userId],
  );
  // Flag sources whose document has since been replaced by a newer version.
  const { rows: current } = await query<{ id: string; current_version_id: string }>(
    "SELECT id, current_version_id FROM documents WHERE user_id = $1",
    [req.userId],
  );
  const currentVersion = new Map(current.map((d) => [d.id, d.current_version_id]));
  for (const m of messages) {
    for (const s of (m.answer?.sources ?? []) as (StoredSource & { outdated?: boolean })[]) {
      s.outdated = currentVersion.get(s.documentId) !== s.versionId;
    }
  }
  res.json({ conversation, messages });
});

// ------------------------------------------------------------------ asking

const askLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  keyGenerator: (req) => req.userId ?? "anon",
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "You're asking questions too quickly. Please wait a moment." },
});

const Ask = z.object({ question: z.string().trim().min(1, "Type a question.").max(4000) });

function sse(res: Response, event: string, data: unknown) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

const NOT_FOUND_TEXT =
  "I couldn't find anything about this in your documents. Try rephrasing the question, or check that the right document is uploaded and selected.";

chatRouter.post("/:id/messages", askLimiter, async (req, res) => {
  const id = Id.parse(req.params.id);
  const { question } = Ask.parse(req.body ?? {});
  const userId = req.userId!;
  const conversation = await getConversation(userId, id);

  const { rows: past } = await query<{ role: "user" | "assistant"; content: string; answer: StoredAnswer | null }>(
    `SELECT role, content, answer FROM messages WHERE conversation_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 8`,
    [id, userId],
  );
  // Only keep complete, answered exchanges as history; failed or redacted turns would mislead the model.
  const history: HistoryTurn[] = [];
  const ordered = past.reverse();
  for (let i = 0; i + 1 < ordered.length; i++) {
    const q = ordered[i];
    const a = ordered[i + 1];
    if (q.role === "user" && a.role === "assistant" && a.content && a.answer?.status !== "redacted") {
      history.push({ role: "user", content: q.content }, { role: "assistant", content: a.content });
      i++;
    }
  }

  await query("INSERT INTO messages (conversation_id, user_id, role, content) VALUES ($1, $2, 'user', $3)", [
    id,
    userId,
    question,
  ]);
  await query(
    `UPDATE conversations SET updated_at = now(), title = CASE WHEN title = 'New chat' THEN $3 ELSE title END
      WHERE id = $1 AND user_id = $2`,
    [id, userId, question.length > 60 ? `${question.slice(0, 57)}...` : question],
  );

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();

  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) abort.abort();
  });

  const save = async (text: string, answer: StoredAnswer) => {
    const { rows } = await query(
      `INSERT INTO messages (conversation_id, user_id, role, content, answer)
       VALUES ($1, $2, 'assistant', $3, $4) RETURNING id, role, content, answer, created_at AS "createdAt"`,
      [id, userId, text, answer],
    );
    return rows[0];
  };

  let streamed = "";
  try {
    const { rows: ready } = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM documents d JOIN document_versions v ON v.id = d.current_version_id
        WHERE d.user_id = $1 AND v.status = 'ready'`,
      [userId],
    );
    if (ready[0].n === 0) {
      const text = "You don't have any processed documents yet. Upload a document and ask again once it shows as ready.";
      const message = await save(text, { status: "no_documents", segments: [{ text, citations: [] }], sources: [] });
      sse(res, "done", { message });
      return res.end();
    }

    sse(res, "status", { stage: "searching" });
    const searchQuery = await standaloneQuery(question, history);
    const chunks = await retrieve(userId, searchQuery, conversation.documentIds);

    if (chunks.length === 0) {
      // Nothing relevant: answer without calling the model, so it has nothing to make things up from.
      const message = await save(NOT_FOUND_TEXT, {
        status: "not_found",
        segments: [{ text: NOT_FOUND_TEXT, citations: [] }],
        sources: [],
        searchQuery,
      });
      sse(res, "done", { message });
      return res.end();
    }

    const sources = chunks.map(toStored);
    sse(res, "sources", { sources, searchQuery });
    sse(res, "status", { stage: "answering" });

    const result = await answerQuestion({
      question,
      history,
      sources: chunks,
      signal: abort.signal,
      onText: (delta) => {
        streamed += delta;
        sse(res, "delta", { text: delta });
      },
    });

    const message = await save(result.text, {
      status: result.status,
      segments: result.segments,
      sources,
      searchQuery,
      checks: result.checks,
    });
    sse(res, "done", { message });
    res.end();
  } catch (err) {
    if (abort.signal.aborted) {
      // The user navigated away or pressed stop: keep what was written so the chat history makes sense.
      if (streamed) {
        await save(streamed, {
          status: "unsupported",
          segments: [{ text: `${streamed}\n\n_(Stopped.)_`, citations: [] }],
          sources: [],
        }).catch(() => {});
      }
      return;
    }
    console.error("answer failed:", err instanceof Error ? err.message : err);
    const text = describeLlmError(err);
    const message = await save("", { status: "error", segments: [{ text, citations: [] }], sources: [] }).catch(() => null);
    sse(res, "error", { error: text, message });
    res.end();
  }
});
