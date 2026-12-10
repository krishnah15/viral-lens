import OpenAI from "openai";
import { config, EMBEDDING_DIMS } from "../config.js";

const openai = new OpenAI({ apiKey: config.OPENAI_API_KEY, maxRetries: 4 });

const BATCH = 96;

/** Embeds texts in batches, preserving order. */
export async function embed(texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH).map((t) => t.slice(0, 24000));
    const res = await openai.embeddings.create({
      model: config.EMBEDDING_MODEL,
      input: batch,
      dimensions: EMBEDDING_DIMS,
    });
    for (const d of res.data.sort((a, b) => a.index - b.index)) out.push(d.embedding);
  }
  return out;
}
