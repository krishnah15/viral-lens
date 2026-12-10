import { randomBytes } from "node:crypto";
import { z } from "zod";

const Env = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters").optional(),
  WEB_ORIGIN: z.string().default("http://localhost:3000"),
  COOKIE_SECURE: z
    .string()
    .default("false")
    .transform((v) => v === "true"),
  // Any OpenAI-compatible chat API. Defaults to Groq.
  GROQ_API_KEY: z.string().min(1, "GROQ_API_KEY is required (get one at https://console.groq.com/keys)"),
  LLM_BASE_URL: z.string().default("https://api.groq.com/openai/v1"),
  LLM_MODEL: z.string().default("openai/gpt-oss-120b"),
  ANSWER_REASONING_EFFORT: z.enum(["low", "medium", "high"]).default("medium"),
  // Embeddings run locally, inside the API process.
  EMBEDDING_MODEL: z.string().default("Xenova/bge-small-en-v1.5"),
  MODEL_CACHE_DIR: z.string().default("./.models"),
  MAX_UPLOAD_MB: z.coerce.number().default(25),
});

const parsed = Env.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment configuration:");
  for (const issue of parsed.error.issues) console.error(`  ${issue.path.join(".")}: ${issue.message}`);
  process.exit(1);
}

if (!parsed.data.JWT_SECRET) {
  console.warn("JWT_SECRET is not set: using a random secret. Sessions will end when the API restarts.");
}

export const config = { ...parsed.data, JWT_SECRET: parsed.data.JWT_SECRET ?? randomBytes(32).toString("hex") };
export const EMBEDDING_DIMS = 384;
