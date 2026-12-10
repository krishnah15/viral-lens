"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useApp } from "@/components/AppContext";
import { btn, Dialog } from "@/components/Dialog";
import { ACCEPT, UploadZone } from "@/components/Upload";
import { api, type Conversation, type DocumentItem } from "@/lib/api";

export default function DocumentsPage() {
  const { documents, documentsLoaded } = useApp();

  return (
    <main className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-8">
        <h1 className="text-2xl font-semibold tracking-tight">Documents</h1>
        <p className="mt-1 text-sm text-stone-500">
          Only you can see your documents. Files are read once and not stored; only their text is kept, and deleting a
          document removes it completely.
        </p>
        <div className="mt-6">
          <UploadZone />
        </div>
        <div className="mt-8 space-y-3">
          {!documentsLoaded && <p className="text-sm text-stone-400">Loading...</p>}
          {documentsLoaded && documents.length === 0 && (
            <p className="text-center text-sm text-stone-500">No documents yet. Upload one to get started.</p>
          )}
          {documents.map((d) => (
            <DocumentCard key={d.id} doc={d} />
          ))}
        </div>
      </div>
    </main>
  );
}

function StatusPill({ doc }: { doc: DocumentItem }) {
  const s = doc.latestStatus;
  if (s === "processing") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
        {doc.currentVersion ? `Processing version ${doc.latestVersion}` : "Processing"}
      </span>
    );
  }
  if (s === "failed") {
    return <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">Failed</span>;
  }
  return <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">Ready</span>;
}

function DocumentCard({ doc }: { doc: DocumentItem }) {
  const { refreshDocuments, refreshConversations } = useApp();
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const ready = doc.currentVersion != null;
  const o = doc.overview;

  async function uploadVersion(file: File) {
    setError(null);
    const form = new FormData();
    form.append("file", file);
    try {
      await api(`/documents/${doc.id}/versions`, { method: "POST", body: form });
      await refreshDocuments();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await api(`/documents/${doc.id}`, { method: "DELETE" });
      await Promise.all([refreshDocuments(), refreshConversations()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed.");
      setBusy(false);
    }
    setConfirm(false);
  }

  async function ask(question?: string) {
    const { conversation } = await api<{ conversation: Conversation }>("/conversations", {
      method: "POST",
      body: JSON.stringify({ documentIds: [doc.id] }),
    });
    if (question) sessionStorage.setItem(`pending-question:${conversation.id}`, question);
    await refreshConversations();
    router.push(`/chat/${conversation.id}`);
  }

  return (
    <article className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate font-medium" title={doc.name}>
              {doc.name}
            </h2>
            <StatusPill doc={doc} />
          </div>
          <p className="mt-1 text-xs text-stone-500">
            {ready && <>Version {doc.currentVersion}</>}
            {doc.pageCount ? <> · {doc.pageCount} pages</> : null}
            {o?.documentType ? <> · {o.documentType}</> : null}
            <> · Updated {new Date(doc.updatedAt).toLocaleDateString()}</>
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          {ready && (
            <button className={btn.secondary} onClick={() => ask()}>
              Ask about this
            </button>
          )}
          <button className={btn.secondary} onClick={() => fileInput.current?.click()} disabled={doc.latestStatus === "processing"}>
            Upload new version
          </button>
          <button className={`${btn.ghost} text-red-600 hover:bg-red-50`} onClick={() => setConfirm(true)}>
            Delete
          </button>
          <input
            ref={fileInput}
            type="file"
            accept={ACCEPT}
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) uploadVersion(f);
              e.target.value = "";
            }}
          />
        </div>
      </div>

      {doc.latestStatus === "failed" && (
        <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {doc.latestError ?? "Processing failed."}
          {ready && ` Answers still use version ${doc.currentVersion}.`}
        </p>
      )}
      {doc.latestStatus === "processing" && ready && (
        <p className="mt-3 text-sm text-stone-500">
          Answers keep using version {doc.currentVersion} until version {doc.latestVersion} is ready, then switch over.
        </p>
      )}
      {(doc.warnings ?? []).map((w) => (
        <p key={w} className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          {w}
        </p>
      ))}
      {error && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      {o && (
        <div className="mt-3">
          <p className={`text-sm leading-relaxed text-stone-700 ${expanded ? "" : "line-clamp-2"}`}>{o.summary}</p>
          {expanded && (
            <div className="mt-3 space-y-3 text-sm">
              {o.cautions.length > 0 && (
                <div className="rounded-lg bg-amber-50 p-3">
                  <p className="font-medium text-amber-900">Worth knowing before you rely on it</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-amber-900">
                    {o.cautions.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                </div>
              )}
              {o.keyTopics.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {o.keyTopics.map((t) => (
                    <span key={t} className="rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-700">
                      {t}
                    </span>
                  ))}
                </div>
              )}
              {o.suggestedQuestions.length > 0 && (
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-stone-400">Try asking</p>
                  <div className="mt-1 flex flex-col items-start gap-1">
                    {o.suggestedQuestions.map((q) => (
                      <button key={q} onClick={() => ask(q)} className="text-left text-stone-700 underline-offset-4 hover:underline">
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <p className="text-xs text-stone-400">This overview was written by AI from the document and may miss things.</p>
            </div>
          )}
          <button onClick={() => setExpanded((v) => !v)} className="mt-1 text-xs font-medium text-stone-500 hover:text-stone-900">
            {expanded ? "Show less" : "Show overview"}
          </button>
        </div>
      )}

      <Dialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={`Delete "${doc.name}"?`}
        actions={
          <>
            <button className={btn.secondary} onClick={() => setConfirm(false)}>
              Cancel
            </button>
            <button className={btn.danger} onClick={remove} disabled={busy}>
              {busy ? "Deleting..." : "Delete permanently"}
            </button>
          </>
        }
      >
        This removes every version of the document and all text taken from it. Past answers that quoted it will be
        removed from your chats too. This cannot be undone.
      </Dialog>
    </article>
  );
}
