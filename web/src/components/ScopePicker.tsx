"use client";

import { useEffect, useRef, useState } from "react";
import { useApp } from "./AppContext";

/** Chooses which documents a chat searches: all of them, or a selection. */
export function ScopePicker({ value, onChange }: { value: string[] | null; onChange: (ids: string[] | null) => void }) {
  const { documents } = useApp();
  const ready = documents.filter((d) => d.currentVersion != null);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  const selected = value?.filter((id) => ready.some((d) => d.id === id)) ?? [];
  const label =
    selected.length === 0
      ? `All documents (${ready.length})`
      : selected.length === 1
        ? ready.find((d) => d.id === selected[0])?.name
        : `${selected.length} documents`;

  const toggle = (id: string) => {
    const next = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
    onChange(next.length ? next : null);
  };

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex max-w-[260px] items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-sm text-stone-700 hover:border-stone-400"
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="text-stone-400">Searching:</span>
        <span className="truncate font-medium">{label}</span>
        <svg viewBox="0 0 20 20" className="h-4 w-4 shrink-0 text-stone-400" aria-hidden>
          <path d="M6 8l4 4 4-4" stroke="currentColor" strokeWidth={1.8} fill="none" strokeLinecap="round" />
        </svg>
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-80 rounded-xl border border-stone-200 bg-white p-2 shadow-lg">
          <button
            onClick={() => onChange(null)}
            className={`w-full rounded-lg px-2 py-1.5 text-left text-sm hover:bg-stone-100 ${selected.length === 0 ? "font-medium" : ""}`}
          >
            All documents
          </button>
          <div className="my-1 border-t border-stone-100" />
          <div className="max-h-72 overflow-y-auto">
            {ready.length === 0 && <p className="px-2 py-1.5 text-sm text-stone-400">No ready documents.</p>}
            {ready.map((d) => (
              <label key={d.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-stone-100">
                <input type="checkbox" checked={selected.includes(d.id)} onChange={() => toggle(d.id)} className="accent-stone-900" />
                <span className="truncate" title={d.name}>
                  {d.name}
                </span>
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
