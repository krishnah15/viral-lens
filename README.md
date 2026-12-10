# Sourced: chat with your documents

Sign up, upload your documents (PDF, Word, Markdown, text, CSV) and ask questions in plain language. Every
answer links to the exact passages it came from. If the answer isn't in your documents, it says so.

## How to run it

You need Docker and a free [Groq API key](https://console.groq.com/keys).

1. Copy the example environment file and paste your Groq key into it:

   ```powershell
   Copy-Item .env.example .env
   ```

   Then open `.env` and set `GROQ_API_KEY=...`.

2. Start everything (database, API, web app):

   ```powershell
   docker compose up --build
   ```

   The first build takes a few minutes: it installs dependencies and downloads the embedding model into the
   image.

3. Open http://localhost:3000, create an account, upload a document and ask a question.

If port 3000 or 4000 is already in use, pick others: `$env:WEB_PORT=3001; $env:API_PORT=4001; docker compose up --build`.

To stop: `docker compose down`. To also delete all data: `docker compose down -v`.

Run the tests:

```powershell
cd api; npm install; npm test
```

## How it works

```
Upload ──► extract text ──► chunk ──► embed (local model) ──► Postgres + pgvector
                                                                      │
Question ──► rewrite follow-ups ──► hybrid search (vector + keyword) ─┘
          ──► top passages ──► LLM (Groq) answers with [n] citations ──► server checks citations ──► UI
```

**Ingestion.** The file is read in memory and never stored. PDFs are parsed with pdf.js using the position of
each piece of text: text is regrouped into lines by baseline, and wide horizontal gaps become column breaks, so
a table row stays `Pallet storage | per pallet / week | 6.50 | Monthly` instead of running together. Running
headers and footers that repeat on most pages are removed. Word tables are kept as rows too; CSV rows become
table rows. Text is split into ~350-token chunks that never cut a table row; a table that has to be split repeats
its header row in every piece, so "6.50" is never separated from "Price (EUR)". Each chunk keeps its page range.
Pages with no selectable text (scans) are reported to the user instead of being silently skipped.

**Embeddings** run locally inside the API (`bge-small-en-v1.5` via transformers.js), so document text is not sent
to a third party to be indexed. Only the handful of passages relevant to a question go to the LLM.

**Overview.** After processing, the LLM writes a short brief of each document: what it is, key topics, three
questions it can answer, and cautions (drafts, deadlines, penalties, unreadable parts, text that tries to
instruct an AI). This is for documents other people wrote.

**Retrieval** is hybrid: pgvector similarity (meaning) and Postgres full-text search (exact terms like clause
numbers, names, codes), merged with reciprocal rank fusion. Every query is filtered by the signed-in user and
by each document's current version. Follow-up questions ("and the second one?") are rewritten into standalone
queries first. A chat can search all documents or a chosen subset.

**Answering.** The top 8 passages are sent as numbered `<source>` blocks. The model must cite every factual
sentence with `[n]` and must start with `[[NOT_FOUND]]` when the answer is not there. If retrieval finds
nothing relevant, the model is not called at all.

**Checking.** The server parses the citations and checks them before anything is saved:

- citations to sources that weren't provided are dropped;
- every figure in a cited sentence (amounts, dates, percentages, durations) must appear in a passage it cites;
  if not, the citation is marked `!` and the user is told which figure to check;
- figures stated with no citation at all (for example in a table the model forgot to cite) are listed so the
  user can check them;
- an answer with no citations at all is shown with a warning not to rely on it.

Clicking a citation opens the passage with the supporting lines highlighted, plus the document name, version
and page.

**Versions.** Uploading a file with the same name as an existing document asks whether it is a new version.
A new version is processed in the background while answers keep using the old one; when it's ready, the
switch and the deletion of the old version's text happen in one database transaction. Old answers that cited
the previous version are labelled as such.

**Deletion.** Deleting a document deletes every version, chunk and embedding, and redacts stored answers that
quoted it. Deleting the account deletes everything.

**Privacy.** Passwords are hashed with bcrypt; sessions are signed, httpOnly, SameSite cookies. Every data query
is scoped by the user id from the session. No document text, question or answer is logged.

## Decisions and trade-offs

- **Verified citations over a nicer-sounding answer.** The model is told to answer only from sources, but a
  prompt is not a guarantee, so the server checks every citation and every figure. This is deliberately
  strict: a correct paraphrase of a number ("ninety days") can be flagged. A false alarm costs a click; a wrong
  figure presented with a real-looking citation costs a bad decision.
- **Don't call the model when nothing matches.** If retrieval finds nothing above a similarity floor, the user
  gets "not found" straight away. It is cheaper, faster, and gives the model nothing to invent from.
- **Groq + a local embedding model.** Groq is fast and has a free tier; it has no embeddings API, so embeddings
  run in the API process. Side benefit: indexing never sends document text out. Cost: the API image is larger
  and embedding a long PDF takes a while on CPU (roughly a minute for a few hundred pages). The LLM layer is
  OpenAI-compatible, so another provider is a config change (`LLM_BASE_URL`, `LLM_MODEL`).
- **Hybrid search.** Vector search alone misses exact tokens (a clause number, an invoice id); keyword search
  alone misses paraphrases. Both run in one database, no extra service.
- **Layout-aware PDF parsing instead of OCR or a document AI service.** Handles text PDFs with tables well,
  free and private. It does not read scans, and multi-column layouts can interleave columns.
- **Don't store the original file.** Less to leak and "delete" stays simple. The cost: you can't download the
  original from the app, and a failed or interrupted upload has to be uploaded again.
- **Ask, don't guess, on same-name uploads.** Silently replacing could lose a document; silently keeping both
  lets answers come from the outdated one.
- **Postgres for everything.** Users, chats, vectors and full-text in one place makes per-user filtering and
  atomic version switches simple transactions.
- **In-process ingestion queue.** Simple and enough for one server. It doesn't survive restarts (jobs in progress
  are marked failed with a clear message) and doesn't scale across instances.

## What I chose not to build, and why

- **OCR for scanned PDFs.** Needs a heavy engine or a paid service; scans are detected and reported instead.
- **Showing the original PDF page.** Would mean storing the original file; the cited passage with page number
  covers the "where did this come from" need.
- **Sharing, teams and roles.** The brief is about private documents; sharing is where privacy bugs come from.
- **Email verification and password reset.** Need an email provider; not essential for a first version.
- **A reranking model.** Would improve ordering, but adds latency and another model to host. Hybrid search with
  rank fusion is a reasonable first step.
- **A separate job queue (Redis/BullMQ).** Not needed at this scale; see the trade-off above.
- **Automated evaluation set.** The next thing I would add: a fixed set of documents and questions with
  expected answers and expected "not found"s, run on every prompt or retrieval change.

## Biggest risks

1. **Confidently wrong answers that pass the checks.** The figure check catches wrong numbers, not wrong
   reasoning (for example, citing the right clause but misreading an exception). Users may still over-trust a
   cited answer.
2. **Retrieval misses.** If the right passage isn't in the top 8, the answer is "not found" or incomplete, even
   though the document contains it. Questions that need the whole document ("list every deadline") are the
   weakest case.
3. **Parsing errors in complex PDFs.** Multi-column layouts, merged table cells and tables split across pages
   can produce misleading text. Scanned documents can't be read at all.
4. **Prompt injection through documents.** Documents are treated as data and the model is told to report
   instructions it finds, but no prompt-level defence is complete.
5. **Privacy depends on every query being scoped correctly.** One missing `user_id` filter would leak data.
   Postgres row-level security would be a stronger second layer.
6. **Third-party model provider.** The passages relevant to each question are sent to Groq. Users with strict
   confidentiality needs may need a provider with a data processing agreement, or a self-hosted model.
7. **Free-tier rate limits.** Groq's free plan limits tokens per minute; under load users see "rate limit
   reached".

## AI setup

I built this with Claude Code. [`CLAUDE.md`](CLAUDE.md) holds the rules it worked under: answer only from
sources, check citations on the server, scope every query by user, switch versions atomically, treat
documents as untrusted, and add tests for extraction, chunking and citation parsing.

**One place the AI was wrong, and how I caught it.** The first PDF extractor Claude wrote decided where table
columns are by measuring the horizontal gap between text items. The unit test that builds a real PDF with a
two-column table (`api/test/ingest.test.ts`) failed: `Gold support $1,200` came out as one cell. pdf.js inserts
whitespace items that span the gap between columns, so every gap measured as zero and tables were flattened
into sentences, which is exactly the "long PDFs full of tables" case users asked about. The fix was to ignore
whitespace-only items and measure gaps between real text. The lesson I took: test parsing against real files,
not hand-made inputs that encode the same assumption as the code.

Two more caught by running real questions end to end rather than trusting unit tests:

- Every answer came back marked "not linked to any passage". The prompt asked for `[1]`-style citations, but
  gpt-oss writes `【1】`. The parser now accepts both, with a regression test.
- In an answer with a fee table, a single citation after the last row made the whole table look sourced. A
  citation now covers only the line it sits on, and figures in uncited text are shown to the user.
