"use client";

import { useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { useApp } from "./AppContext";
import { btn, Dialog } from "./Dialog";

const ACCEPT = ".pdf,.docx,.txt,.md,.csv";

interface Duplicate {
  file: File;
  existing: { id: string; name: string };
}

/** Handles uploads, including asking whether a same-named file is a new version. */
export function useUploader() {
  const { refreshDocuments } = useApp();
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(0);
  const [queue, setQueue] = useState<Duplicate[]>([]);

  async function send(file: File, mode: "auto" | "new" | "replace" = "auto") {
    const form = new FormData();
    form.append("file", file);
    form.append("mode", mode);
    setBusy((n) => n + 1);
    try {
      await api("/documents", { method: "POST", body: form });
      await refreshDocuments();
    } catch (err) {
      if (err instanceof ApiError && err.code === "DUPLICATE_NAME") {
        setQueue((q) => [...q, { file, existing: err.details!.existing! }]);
      } else {
        setErrors((e) => [...e, `${file.name}: ${err instanceof Error ? err.message : "Upload failed."}`]);
      }
    } finally {
      setBusy((n) => n - 1);
    }
  }

  async function uploadFiles(files: FileList | File[]) {
    setErrors([]);
    await Promise.all([...files].map((f) => send(f)));
  }

  const current = queue[0];
  const resolve = async (mode: "new" | "replace" | null) => {
    setQueue((q) => q.slice(1));
    if (mode && current) await send(current.file, mode);
  };

  const dialog = (
    <Dialog
      open={!!current}
      onClose={() => resolve(null)}
      title="Is this a new version?"
      actions={
        <>
          <button className={btn.ghost} onClick={() => resolve(null)}>
            Cancel
          </button>
          <button className={btn.secondary} onClick={() => resolve("new")}>
            Keep both
          </button>
          <button className={btn.primary} onClick={() => resolve("replace")}>
            Replace with new version
          </button>
        </>
      }
    >
      You already have a document called <strong className="text-stone-900">{current?.existing.name}</strong>.
      <br />
      <br />
      If this is a newer version, replace it: answers will only use the new version once it has been processed, and the
      old version&apos;s text is deleted.
    </Dialog>
  );

  return { uploadFiles, busy: busy > 0, errors, dialog, sendVersion: send };
}

export function UploadZone({ compact = false }: { compact?: boolean }) {
  const { uploadFiles, busy, errors, dialog } = useUploader();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  return (
    <div>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          if (e.dataTransfer.files.length) uploadFiles(e.dataTransfer.files);
        }}
        onClick={() => input.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
        className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed text-center transition ${
          compact ? "px-4 py-6" : "px-6 py-10"
        } ${over ? "border-stone-900 bg-stone-100" : "border-stone-300 bg-white hover:border-stone-400"}`}
      >
        <svg viewBox="0 0 24 24" className="mb-2 h-6 w-6 text-stone-400" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
          <path d="M12 16V4m0 0l-4 4m4-4l4 4M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <p className="text-sm font-medium text-stone-800">{busy ? "Uploading..." : "Drop files here or click to upload"}</p>
        <p className="mt-1 text-xs text-stone-500">PDF, Word (.docx), text, Markdown or CSV. Up to 25 MB each.</p>
        <input
          ref={input}
          type="file"
          multiple
          accept={ACCEPT}
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) uploadFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </div>
      {errors.length > 0 && (
        <ul className="mt-3 space-y-1">
          {errors.map((e) => (
            <li key={e} role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
              {e}
            </li>
          ))}
        </ul>
      )}
      {dialog}
    </div>
  );
}

export { ACCEPT };
