import { Router, type NextFunction, type Request, type Response } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { config } from "./config.js";
import { query } from "./db.js";
import { HttpError } from "./lib/http.js";

const COOKIE = "session";
const SESSION_DAYS = 7;
const DUMMY_HASH = bcrypt.hashSync("timing-equaliser", 12);

declare global {
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

const Credentials = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(254),
  password: z.string().min(8, "Password must be at least 8 characters.").max(200),
});

function setSession(res: Response, userId: string) {
  const token = jwt.sign({ sub: userId }, config.JWT_SECRET, { expiresIn: `${SESSION_DAYS}d` });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.COOKIE_SECURE,
    maxAge: SESSION_DAYS * 24 * 3600 * 1000,
    path: "/",
  });
}

/** Every data route goes through this. The user id comes only from the signed cookie. */
export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = req.cookies?.[COOKIE];
  if (!token) return next(new HttpError(401, "Please sign in."));
  try {
    const payload = jwt.verify(token, config.JWT_SECRET) as { sub: string };
    const { rows } = await query("SELECT id FROM users WHERE id = $1", [payload.sub]);
    if (!rows[0]) return next(new HttpError(401, "Please sign in."));
    req.userId = payload.sub;
    next();
  } catch {
    next(new HttpError(401, "Your session has expired. Please sign in again."));
  }
}

export const authRouter = Router();

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });

authRouter.post("/signup", authLimiter, async (req, res) => {
  const parsed = Credentials.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const { email, password } = parsed.data;
  const hash = await bcrypt.hash(password, 12);
  const { rows } = await query<{ id: string }>(
    "INSERT INTO users (email, password_hash) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING RETURNING id",
    [email, hash],
  );
  if (!rows[0]) throw new HttpError(409, "An account with this email already exists.");
  setSession(res, rows[0].id);
  res.status(201).json({ user: { id: rows[0].id, email } });
});

authRouter.post("/login", authLimiter, async (req, res) => {
  const parsed = Credentials.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, "Invalid email or password.");
  const { email, password } = parsed.data;
  const { rows } = await query<{ id: string; password_hash: string }>(
    "SELECT id, password_hash FROM users WHERE email = $1",
    [email],
  );
  // Compare even when the user does not exist, so timing does not reveal which emails are registered.
  const hash = rows[0]?.password_hash ?? DUMMY_HASH;
  const ok = await bcrypt.compare(password, hash);
  if (!rows[0] || !ok) throw new HttpError(401, "Invalid email or password.");
  setSession(res, rows[0].id);
  res.json({ user: { id: rows[0].id, email } });
});

authRouter.post("/logout", (_req, res) => {
  res.clearCookie(COOKIE, { path: "/" });
  res.json({ ok: true });
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const { rows } = await query("SELECT id, email FROM users WHERE id = $1", [req.userId]);
  res.json({ user: rows[0] });
});

/** Deletes the account and, through ON DELETE CASCADE, every document, chunk, chat and message. */
authRouter.delete("/account", requireAuth, async (req, res) => {
  await query("DELETE FROM users WHERE id = $1", [req.userId]);
  res.clearCookie(COOKIE, { path: "/" });
  res.json({ ok: true });
});
