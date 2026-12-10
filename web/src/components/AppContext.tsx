"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api, ApiError, type Conversation, type DocumentItem, type User } from "@/lib/api";

interface AppState {
  user: User;
  documents: DocumentItem[];
  documentsLoaded: boolean;
  refreshDocuments: () => Promise<void>;
  conversations: Conversation[];
  refreshConversations: () => Promise<void>;
}

const Ctx = createContext<AppState | null>(null);

export function useApp() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp outside AppProvider");
  return v;
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [documentsLoaded, setDocumentsLoaded] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [error, setError] = useState<string | null>(null);

  const onError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) router.replace("/login");
      else setError(err instanceof Error ? err.message : "Something went wrong.");
    },
    [router],
  );

  const refreshDocuments = useCallback(async () => {
    try {
      const { documents } = await api<{ documents: DocumentItem[] }>("/documents");
      setDocuments(documents);
      setDocumentsLoaded(true);
    } catch (err) {
      onError(err);
    }
  }, [onError]);

  const refreshConversations = useCallback(async () => {
    try {
      const { conversations } = await api<{ conversations: Conversation[] }>("/conversations");
      setConversations(conversations);
    } catch (err) {
      onError(err);
    }
  }, [onError]);

  useEffect(() => {
    api<{ user: User }>("/auth/me")
      .then(({ user }) => {
        setUser(user);
        refreshDocuments();
        refreshConversations();
      })
      .catch(onError);
  }, [onError, refreshDocuments, refreshConversations]);

  // Poll while anything is still processing.
  const processing = documents.some((d) => d.latestStatus === "processing");
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(refreshDocuments, 2000);
    return () => clearInterval(t);
  }, [processing, refreshDocuments]);

  if (error && !user) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center">
        <div>
          <p className="text-stone-700">{error}</p>
          <button className="mt-4 text-sm underline" onClick={() => location.reload()}>
            Try again
          </button>
        </div>
      </div>
    );
  }
  if (!user) {
    return <div className="flex h-full items-center justify-center text-sm text-stone-400">Loading...</div>;
  }

  return (
    <Ctx.Provider value={{ user, documents, documentsLoaded, refreshDocuments, conversations, refreshConversations }}>
      {children}
    </Ctx.Provider>
  );
}
