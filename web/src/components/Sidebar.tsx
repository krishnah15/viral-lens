"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import { useApp } from "./AppContext";
import { btn, Dialog } from "./Dialog";
import { Logo } from "./Logo";

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { user, conversations, documents, refreshConversations } = useApp();
  const pathname = usePathname();
  const router = useRouter();
  const [confirmAccount, setConfirmAccount] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);

  const processing = documents.filter((d) => d.latestStatus === "processing").length;

  async function logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    router.replace("/login");
  }

  async function deleteAccount() {
    await api("/auth/account", { method: "DELETE" });
    router.replace("/signup");
  }

  async function deleteConversation(id: string) {
    setDeleting(id);
    await api(`/conversations/${id}`, { method: "DELETE" }).catch(() => {});
    await refreshConversations();
    setDeleting(null);
    if (pathname === `/chat/${id}`) router.push("/chat");
  }

  const navItem = (href: string, active: boolean) =>
    `flex items-center justify-between rounded-lg px-3 py-2 text-sm ${
      active ? "bg-stone-200/70 font-medium text-stone-900" : "text-stone-600 hover:bg-stone-100"
    }`;

  return (
    <nav className="flex h-full flex-col gap-4 p-3">
      <div className="px-2 pt-1">
        <Logo />
      </div>

      <div className="space-y-1">
        <Link href="/chat" onClick={onNavigate} className={`${btn.primary} flex items-center justify-center gap-2`}>
          <span aria-hidden>+</span> New chat
        </Link>
        <Link href="/documents" onClick={onNavigate} className={navItem("/documents", pathname === "/documents")}>
          <span>Documents</span>
          <span className="text-xs text-stone-500">
            {processing > 0 ? `${processing} processing` : documents.length}
          </span>
        </Link>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <p className="px-3 pb-1 text-xs font-medium uppercase tracking-wide text-stone-400">Chats</p>
        {conversations.length === 0 && <p className="px-3 py-2 text-sm text-stone-400">No chats yet.</p>}
        <ul className="space-y-0.5">
          {conversations.map((c) => (
            <li key={c.id} className="group relative">
              <Link
                href={`/chat/${c.id}`}
                onClick={onNavigate}
                className={`${navItem(`/chat/${c.id}`, pathname === `/chat/${c.id}`)} pr-8`}
                title={c.title}
              >
                <span className="truncate">{c.title}</span>
              </Link>
              <button
                aria-label={`Delete chat ${c.title}`}
                disabled={deleting === c.id}
                onClick={() => deleteConversation(c.id)}
                className="absolute right-1 top-1/2 hidden -translate-y-1/2 rounded p-1 text-stone-400 hover:bg-stone-200 hover:text-stone-700 group-hover:block"
              >
                <svg viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor" aria-hidden>
                  <path d="M6 6l8 8M14 6l-8 8" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" />
                </svg>
              </button>
            </li>
          ))}
        </ul>
      </div>

      <div className="border-t border-stone-200 pt-3">
        <p className="truncate px-3 text-sm text-stone-600" title={user.email}>
          {user.email}
        </p>
        <div className="mt-1 flex gap-1">
          <button onClick={logout} className={`${btn.ghost} flex-1 text-left`}>
            Sign out
          </button>
          <button onClick={() => setConfirmAccount(true)} className={`${btn.ghost} text-red-600 hover:bg-red-50`}>
            Delete account
          </button>
        </div>
      </div>

      <Dialog
        open={confirmAccount}
        onClose={() => setConfirmAccount(false)}
        title="Delete your account?"
        actions={
          <>
            <button className={btn.secondary} onClick={() => setConfirmAccount(false)}>
              Cancel
            </button>
            <button className={btn.danger} onClick={deleteAccount}>
              Delete everything
            </button>
          </>
        }
      >
        This permanently deletes your account, every document, all extracted text and every chat. It cannot be undone.
      </Dialog>
    </nav>
  );
}
