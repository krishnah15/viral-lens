"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, ask, type Conversation, type Message, type Source } from "@/lib/api";
import { useApp } from "./AppContext";
import { AnswerView, Markdown, SourcePanel, type OpenSource } from "./AnswerView";
import { ScopePicker } from "./ScopePicker";
import { UploadZone } from "./Upload";

interface Pending {
  question: string;
  stage: "searching" | "answering";
  sources: Source[];
  text: string;
}

export function ChatView({ conversationId }: { conversationId?: string }) {
  const router = useRouter();
  const { documents, documentsLoaded, refreshConversations } = useApp();
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(!!conversationId);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scope, setScope] = useState<string[] | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openSource, setOpenSource] = useState<OpenSource | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const readyDocs = documents.filter((d) => d.currentVersion != null);
  const processingDocs = documents.filter((d) => d.latestStatus === "processing");

  const send = useCallback(
    async (question: string, convId: string) => {
      setError(null);
      setPending({ question, stage: "searching", sources: [], text: "" });
      const abort = new AbortController();
      abortRef.current = abort;
      try {
        for await (const ev of ask(convId, question, abort.signal)) {
          if (ev.event === "status") setPending((p) => p && { ...p, stage: ev.data.stage });
          else if (ev.event === "sources") setPending((p) => p && { ...p, sources: ev.data.sources });
          else if (ev.event === "delta") setPending((p) => p && { ...p, text: p.text + ev.data.text });
          else if (ev.event === "done" || ev.event === "error") {
            const reply = ev.data.message;
            const userMsg: Message = {
              id: `local-${Date.now()}`,
              role: "user",
              content: question,
              answer: null,
              createdAt: new Date().toISOString(),
            };
            setMessages((m) => [...m, userMsg, ...(reply ? [reply] : [])]);
            setConversation((c) =>
              c && c.title === "New chat" ? { ...c, title: question.length > 60 ? `${question.slice(0, 57)}...` : question } : c,
            );
            if (ev.event === "error" && !reply) setError(ev.data.error);
            setPending(null);
          }
        }
      } catch (err) {
        if (!abort.signal.aborted) setError(err instanceof ApiError ? err.message : "Something went wrong.");
      } finally {
        if (abort.signal.aborted) {
          // Reload so the partial answer the server saved is shown.
          const data = await api<{ messages: Message[] }>(`/conversations/${convId}`).catch(() => null);
          if (data) setMessages(data.messages);
        }
        setPending(null);
        abortRef.current = null;
        refreshConversations();
      }
    },
    [refreshConversations],
  );

  // Load an existing conversation, then send a question queued from elsewhere (new chat, suggested question).
  useEffect(() => {
    if (!conversationId) return;
    let cancelled = false;
    api<{ conversation: Conversation; messages: Message[] }>(`/conversations/${conversationId}`)
      .then((data) => {
        if (cancelled) return;
        setConversation(data.conversation);
        setScope(data.conversation.documentIds);
        setMessages(data.messages);
        setLoading(false);
        const key = `pending-question:${conversationId}`;
        const queued = sessionStorage.getItem(key);
        if (queued) {
          sessionStorage.removeItem(key);
          send(queued, conversationId);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof ApiError && err.status === 404 ? "This chat doesn't exist." : "Couldn't load this chat.");
        setLoading(false);
      });
    return () => {
      cancelled = true;
      abortRef.current?.abort();
    };
  }, [conversationId, send]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, pending?.text, pending?.stage]);

  async function submit(question: string) {
    if (!conversationId) {
      try {
        const { conversation } = await api<{ conversation: Conversation }>("/conversations", {
          method: "POST",
          body: JSON.stringify({ documentIds: scope }),
        });
        sessionStorage.setItem(`pending-question:${conversation.id}`, question);
        await refreshConversations();
        router.push(`/chat/${conversation.id}`);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Couldn't start a chat.");
      }
      return;
    }
    send(question, conversationId);
  }

  async function changeScope(ids: string[] | null) {
    setScope(ids);
    if (conversationId) {
      await api(`/conversations/${conversationId}`, { method: "PATCH", body: JSON.stringify({ documentIds: ids }) }).catch(
        () => {},
      );
    }
  }

  if (loadError) {
    return (
      <div className="flex flex-1 items-center justify-center text-center">
        <div>
          <p className="text-stone-600">{loadError}</p>
          <Link href="/chat" className="mt-3 inline-block text-sm underline">
            Start a new chat
          </Link>
        </div>
      </div>
    );
  }

  const suggestions = readyDocs
    .flatMap((d) => (d.overview?.suggestedQuestions ?? []).slice(0, 2))
    .slice(0, 4);
  const empty = !loading && messages.length === 0 && !pending;

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-stone-200 px-4 py-2.5">
          <h1 className="truncate text-sm font-medium text-stone-700">{conversation?.title ?? "New chat"}</h1>
          {readyDocs.length > 0 && <ScopePicker value={scope} onChange={changeScope} />}
        </header>

        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl px-4 py-6">
            {loading && <p className="text-center text-sm text-stone-400">Loading...</p>}

            {empty && documentsLoaded && (
              <div className="mx-auto max-w-xl pt-8 text-center">
                {documents.length === 0 ? (
                  <>
                    <h2 className="text-2xl font-semibold tracking-tight">Start by uploading a document</h2>
                    <p className="mt-2 text-sm text-stone-500">
                      Contracts, policies, manuals, reports. Then ask questions in plain language; every answer links to
                      the passage it came from.
                    </p>
                    <div className="mt-6 text-left">
                      <UploadZone compact />
                    </div>
                  </>
                ) : readyDocs.length === 0 ? (
                  <>
                    <h2 className="text-xl font-semibold tracking-tight">Reading your documents...</h2>
                    <p className="mt-2 text-sm text-stone-500">
                      {processingDocs.length > 0
                        ? "You can ask questions as soon as a document shows as ready. Large PDFs can take a minute."
                        : "None of your documents could be processed. Check the Documents page for details."}
                    </p>
                  </>
                ) : (
                  <>
                    <h2 className="text-2xl font-semibold tracking-tight">What do you want to know?</h2>
                    <p className="mt-2 text-sm text-stone-500">
                      Answers come only from your documents. If the answer isn&apos;t there, you&apos;ll be told.
                    </p>
                    {suggestions.length > 0 && (
                      <div className="mt-6 grid gap-2 text-left sm:grid-cols-2">
                        {suggestions.map((q) => (
                          <button
                            key={q}
                            onClick={() => submit(q)}
                            className="rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-sm text-stone-700 hover:border-stone-400"
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            <div className="space-y-6">
              {messages.map((m) =>
                m.role === "user" ? (
                  <UserBubble key={m.id} text={m.content} />
                ) : (
                  <div key={m.id}>
                    {m.answer ? (
                      <AnswerView answer={m.answer} onOpen={setOpenSource} />
                    ) : (
                      <Markdown text={m.content} />
                    )}
                  </div>
                ),
              )}
              {pending && (
                <>
                  <UserBubble text={pending.question} />
                  <div>
                    {pending.text ? (
                      <Markdown text={pending.text.replace(/【\s*([\d,\s]+?)(?:†[^】]*)?\s*】/g, "[$1]") + " ▍"} />
                    ) : (
                      <p className="flex items-center gap-2 text-sm text-stone-500">
                        <span className="h-2 w-2 animate-pulse rounded-full bg-stone-400" />
                        {pending.stage === "searching"
                          ? "Searching your documents..."
                          : `Reading ${pending.sources.length} relevant passage${pending.sources.length === 1 ? "" : "s"}...`}
                      </p>
                    )}
                  </div>
                </>
              )}
              {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
            </div>
            <div ref={bottomRef} />
          </div>
        </main>

        <Composer
          disabled={readyDocs.length === 0 && documents.length > 0}
          busy={!!pending}
          onSubmit={submit}
          onStop={() => abortRef.current?.abort()}
        />
      </div>
      <SourcePanel open={openSource} onClose={() => setOpenSource(null)} />
    </div>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-stone-900 px-4 py-2.5 text-[15px] text-white">
        {text}
      </p>
    </div>
  );
}

function Composer({
  disabled,
  busy,
  onSubmit,
  onStop,
}: {
  disabled: boolean;
  busy: boolean;
  onSubmit: (q: string) => void;
  onStop: () => void;
}) {
  const [value, setValue] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [value]);

  const go = () => {
    const q = value.trim();
    if (!q || busy || disabled) return;
    onSubmit(q);
    setValue("");
  };

  return (
    <div className="border-t border-stone-200 bg-stone-50 px-4 py-3">
      <div className="mx-auto flex max-w-3xl items-end gap-2 rounded-2xl border border-stone-300 bg-white p-2 shadow-sm focus-within:border-stone-900">
        <textarea
          ref={ref}
          rows={1}
          value={value}
          disabled={disabled}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              go();
            }
          }}
          placeholder={disabled ? "Waiting for your documents to be ready..." : "Ask a question about your documents"}
          className="max-h-[200px] flex-1 resize-none bg-transparent px-2 py-1.5 text-[15px] outline-none placeholder:text-stone-400"
        />
        {busy ? (
          <button onClick={onStop} className="rounded-xl border border-stone-300 px-3 py-1.5 text-sm font-medium hover:bg-stone-50">
            Stop
          </button>
        ) : (
          <button
            onClick={go}
            disabled={!value.trim() || disabled}
            className="rounded-xl bg-stone-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-stone-800 disabled:opacity-40"
          >
            Ask
          </button>
        )}
      </div>
      <p className="mx-auto mt-1.5 max-w-3xl text-center text-xs text-stone-400">
        Answers are generated by AI from your documents. Check the cited passages for anything important.
      </p>
    </div>
  );
}
