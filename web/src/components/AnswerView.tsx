"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { pagesLabel, type Answer, type Source } from "@/lib/api";

export interface OpenSource {
  source: Source;
  number: number;
  quotes: string[];
}

/** Numbers cited sources in the order they are first cited. */
export function numberCitations(answer: Answer) {
  const numberOf = new Map<number, number>();
  const quotes = new Map<number, string[]>();
  for (const seg of answer.segments) {
    for (const c of seg.citations) {
      if (!numberOf.has(c.source)) numberOf.set(c.source, numberOf.size + 1);
      const q = quotes.get(c.source) ?? [];
      if (!q.includes(c.quote)) q.push(c.quote);
      quotes.set(c.source, q);
    }
  }
  return { numberOf, quotes };
}

function toMarkdown(answer: Answer, numberOf: Map<number, number>) {
  return answer.segments
    .map((seg) => {
      const nums = [...new Set(seg.citations.map((c) => numberOf.get(c.source)!))];
      if (nums.length === 0) return seg.text;
      // Keep the marker on the same line as the text it supports.
      const trailing = seg.text.match(/\s*$/)?.[0] ?? "";
      const flag = seg.unverified?.length ? "-unverified" : "";
      return seg.text.trimEnd() + nums.map((n) => ` [${n}](#cite-${n}${flag})`).join("") + trailing;
    })
    .join("");
}

export function Markdown({ text, onCite }: { text: string; onCite?: (n: number) => void }) {
  return (
    <div className="prose-answer text-[15px] text-stone-800">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => {
            if (href?.startsWith("#cite-")) {
              const n = parseInt(href.slice(6), 10);
              const unverified = href.endsWith("-unverified");
              return (
                <button
                  type="button"
                  onClick={() => onCite?.(n)}
                  title={unverified ? "A figure in this sentence was not found in this source. Check it." : `Show source ${n}`}
                  className={`mx-0.5 inline-flex h-5 min-w-5 -translate-y-px items-center justify-center rounded-md px-1 align-middle text-[11px] font-semibold hover:bg-stone-900 hover:text-white ${
                    unverified ? "bg-amber-200 text-amber-900 ring-1 ring-amber-400" : "bg-stone-200 text-stone-700"
                  }`}
                  aria-label={unverified ? `Show source ${n} (figure not verified)` : `Show source ${n}`}
                >
                  {n}
                  {unverified && "!"}
                </button>
              );
            }
            return (
              <a href={href} target="_blank" rel="noreferrer noopener" className="underline">
                {children}
              </a>
            );
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

const BANNERS: Partial<Record<Answer["status"], { cls: string; text: string }>> = {
  unsupported: {
    cls: "bg-amber-50 text-amber-900",
    text: "This answer isn't linked to any passage in your documents. Don't rely on it without checking the documents yourself.",
  },
};

export function AnswerView({ answer, onOpen }: { answer: Answer; onOpen: (s: OpenSource) => void }) {
  if (answer.status === "redacted") {
    return (
      <p className="text-sm italic text-stone-500">
        This answer was removed because a document it was based on has been deleted.
      </p>
    );
  }
  if (answer.status === "error") {
    return <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{answer.segments[0]?.text}</p>;
  }

  const { numberOf, quotes } = numberCitations(answer);
  const open = (n: number) => {
    const idx = [...numberOf].find(([, num]) => num === n)?.[0];
    if (idx == null) return;
    onOpen({ source: answer.sources[idx], number: n, quotes: quotes.get(idx) ?? [] });
  };
  const cited = [...numberOf].map(([idx, n]) => ({ idx, n, s: answer.sources[idx] }));
  const outdated = [...new Set(cited.filter((c) => c.s.outdated).map((c) => c.s.documentName))];
  const banner = BANNERS[answer.status];
  const unverified = [...new Set(answer.segments.flatMap((s) => s.unverified ?? []))];

  return (
    <div>
      {banner && <p className={`mb-2 rounded-lg px-3 py-2 text-sm ${banner.cls}`}>{banner.text}</p>}
      {unverified.length > 0 && (
        <p className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Check before relying on this: {unverified.length === 1 ? "the figure" : "the figures"}{" "}
          <strong>{unverified.join(", ")}</strong> could not be found in the cited passages (marked with !).
        </p>
      )}
      {answer.status === "answered" && (answer.checks?.uncitedFigures?.length ?? 0) > 0 && (
        <p className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Some figures in this answer are not linked to a source:{" "}
          <strong>{answer.checks!.uncitedFigures!.join(", ")}</strong>. Check them in the cited passages.
        </p>
      )}
      {outdated.length > 0 && (
        <p className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          A newer version of {outdated.join(", ")} has been uploaded since this answer. Ask again to get an answer from the
          current version.
        </p>
      )}
      <Markdown text={toMarkdown(answer, numberOf)} onCite={open} />
      {cited.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {cited.map(({ idx, n, s }) => (
            <button
              key={idx}
              onClick={() => open(n)}
              className="flex max-w-full items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2 py-1 text-left text-xs text-stone-600 hover:border-stone-400"
            >
              <span className="flex h-4 min-w-4 items-center justify-center rounded bg-stone-200 px-1 text-[10px] font-semibold text-stone-700">
                {n}
              </span>
              <span className="truncate">{s.documentName}</span>
              {pagesLabel(s) && <span className="shrink-0 text-stone-400">{pagesLabel(s)}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Shows the passage a citation points to, with the cited lines highlighted. */
export function SourcePanel({ open, onClose }: { open: OpenSource | null; onClose: () => void }) {
  if (!open) return null;
  const { source, number, quotes } = open;
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  const quoteText = quotes.map(norm);
  const lines = source.content.split("\n");

  return (
    <aside className="fixed inset-0 z-40 flex flex-col bg-white lg:static lg:z-auto lg:w-[420px] lg:shrink-0 lg:border-l lg:border-stone-200">
      <div className="flex items-start gap-3 border-b border-stone-200 p-4">
        <span className="mt-0.5 flex h-6 min-w-6 items-center justify-center rounded-md bg-stone-900 px-1 text-xs font-semibold text-white">
          {number}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium" title={source.documentName}>
            {source.documentName}
          </p>
          <p className="text-xs text-stone-500">
            Version {source.version}
            {pagesLabel(source) && ` · ${pagesLabel(source)}`}
          </p>
        </div>
        <button onClick={onClose} aria-label="Close source" className="rounded p-1 text-stone-500 hover:bg-stone-100">
          <svg viewBox="0 0 20 20" className="h-5 w-5" aria-hidden>
            <path d="M6 6l8 8M14 6l-8 8" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" />
          </svg>
        </button>
      </div>
      {source.outdated && (
        <p className="mx-4 mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          This passage is from an older version. The document has been updated since.
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <p className="mb-2 text-xs font-medium uppercase tracking-wide text-stone-400">Passage from the document</p>
        <div className="space-y-0.5 font-mono text-[13px] leading-relaxed text-stone-700">
          {lines.map((line, i) => {
            const hit = line.trim() && quoteText.some((q) => q.includes(norm(line)));
            return (
              <p key={i} className={`whitespace-pre-wrap break-words rounded px-1 ${hit ? "bg-yellow-100 text-stone-900" : ""}`}>
                {line || " "}
              </p>
            );
          })}
        </div>
        <p className="mt-4 text-xs text-stone-400">Highlighted lines are the exact text the answer cites.</p>
      </div>
    </aside>
  );
}
