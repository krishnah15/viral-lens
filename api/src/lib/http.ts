import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message, code: err.code, details: err.details });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({ error: err.issues[0]?.message ?? "Invalid request." });
    return;
  }
  // multer errors (file too large etc.)
  if (err && typeof err === "object" && "code" in err && (err as any).name === "MulterError") {
    const code = (err as any).code as string;
    const message = code === "LIMIT_FILE_SIZE" ? "File is too large." : "Upload failed.";
    res.status(400).json({ error: message, code });
    return;
  }
  // Never log request bodies or document content: they are private.
  console.error("Unhandled error:", err instanceof Error ? err.stack : err);
  res.status(500).json({ error: "Something went wrong. Please try again." });
}
