export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export interface User {
  id: string;
  email: string;
}

export interface Overview {
  summary: string;
  documentType: string;
  keyTopics: string[];
  suggestedQuestions: string[];
  cautions: string[];
}

export interface DocumentItem {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  currentVersion: number | null;
  pageCount: number | null;
  chunkCount: number | null;
  warnings: string[] | null;
  overview: Overview | null;
  latestVersionId: string;
  latestVersion: number;
  latestStatus: "processing" | "ready" | "failed" | "superseded";
  latestError: string | null;
  latestFilename: string;
}

export interface Conversation {
  id: string;
  title: string;
  documentIds: string[] | null;
  updatedAt: string;
}

export interface Source {
  documentId: string;
  versionId: string;
  documentName: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  content: string;
  outdated?: boolean;
}

export interface Citation {
  source: number;
  quote: string;
}

export interface Segment {
  text: string;
  citations: Citation[];
  /** Figures in this sentence that were not found in the passages it cites. */
  unverified?: string[];
}

export type AnswerStatus =
  | "answered"
  | "unsupported"
  | "not_found"
  | "no_documents"
  | "error"
  | "redacted";

export interface Answer {
  status: AnswerStatus;
  segments: Segment[];
  sources: Source[];
  searchQuery?: string;
  checks?: { invalidCitations: number[]; unverifiedSentences: number; uncitedFigures?: string[] };
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  answer: Answer | null;
  createdAt: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public details?: { existing?: { id: string; name: string } },
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const isForm = init.body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      credentials: "include",
      headers: isForm ? init.headers : { "Content-Type": "application/json", ...init.headers },
    });
  } catch {
    throw new ApiError(0, "Can't reach the server. Check that it is running.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? "Request failed.", data.code, data.details);
  return data as T;
}

export const pagesLabel = (s: { pageStart: number | null; pageEnd: number | null }) =>
  s.pageStart == null ? null : s.pageStart === s.pageEnd ? `p. ${s.pageStart}` : `pp. ${s.pageStart}-${s.pageEnd}`;

type StreamEvent =
  | { event: "status"; data: { stage: "searching" | "answering" } }
  | { event: "sources"; data: { sources: Source[]; searchQuery: string } }
  | { event: "delta"; data: { text: string } }
  | { event: "done"; data: { message: Message } }
  | { event: "error"; data: { error: string; message: Message | null } };

/** POSTs a question and yields server-sent events as they arrive. */
export async function* ask(conversationId: string, question: string, signal: AbortSignal): AsyncGenerator<StreamEvent> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/conversations/${conversationId}/messages`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question }),
      signal,
    });
  } catch {
    if (signal.aborted) return;
    throw new ApiError(0, "Can't reach the server. Check that it is running.");
  }
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.error ?? "Request failed.");
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let idx: number;
    while ((idx = buffer.indexOf("\n\n")) >= 0) {
      const raw = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      let event = "message";
      let data = "";
      for (const line of raw.split("\n")) {
        if (line.startsWith("event: ")) event = line.slice(7);
        else if (line.startsWith("data: ")) data += line.slice(6);
      }
      if (data) yield { event, data: JSON.parse(data) } as StreamEvent;
    }
  }
}
