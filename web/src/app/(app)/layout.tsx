"use client";

import { useState } from "react";
import { AppProvider } from "@/components/AppContext";
import { Sidebar } from "@/components/Sidebar";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <AppProvider>
      <div className="flex h-full">
        <aside className="hidden w-64 shrink-0 border-r border-stone-200 bg-stone-100/60 md:block">
          <Sidebar />
        </aside>
        {open && (
          <div className="fixed inset-0 z-40 md:hidden" onClick={() => setOpen(false)}>
            <div className="absolute inset-0 bg-stone-900/30" />
            <aside className="absolute inset-y-0 left-0 w-72 bg-stone-50 shadow-xl" onClick={(e) => e.stopPropagation()}>
              <Sidebar onNavigate={() => setOpen(false)} />
            </aside>
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center border-b border-stone-200 px-3 py-2 md:hidden">
            <button aria-label="Open menu" onClick={() => setOpen(true)} className="rounded p-2 hover:bg-stone-100">
              <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
                <path d="M3 5h14M3 10h14M3 15h14" strokeLinecap="round" />
              </svg>
            </button>
            <span className="ml-2 font-semibold">Sourced</span>
          </div>
          {children}
        </div>
      </div>
    </AppProvider>
  );
}
