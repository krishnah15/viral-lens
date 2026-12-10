import { env, pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";
import { config, EMBEDDING_DIMS } from "../config.js";

/**
 * Embeddings run locally with a small open model (bge-small-en-v1.5, 384 dimensions).
 * Document text is never sent to a third party just to be indexed; only the few
 * passages relevant to a question are sent to the LLM.
 */
env.cacheDir = config.MODEL_CACHE_DIR;
env.allowRemoteModels = true;

let extractor: Promise<FeatureExtractionPipeline> | null = null;
function getExtractor() {
  extractor ??= pipeline("feature-extraction", config.EMBEDDING_MODEL, { dtype: "fp32" });
  return extractor;
}

/** bge models expect this instruction in front of search queries (not in front of passages). */
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";
const BATCH = 16;

async function run(texts: string[]): Promise<number[][]> {
  const ext = await getExtractor();
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    // The model reads at most 512 tokens; chunks are sized well under that.
    const batch = texts.slice(i, i + BATCH).map((t) => t.slice(0, 3000));
    const tensor = await ext(batch, { pooling: "cls", normalize: true });
    const rows = tensor.tolist() as number[][];
    for (const r of rows) {
      if (r.length !== EMBEDDING_DIMS) throw new Error(`Embedding model returned ${r.length} dims, expected ${EMBEDDING_DIMS}`);
      out.push(r);
    }
  }
  return out;
}

export const embedPassages = (texts: string[]) => run(texts);
export const embedQuery = async (text: string) => (await run([QUERY_PREFIX + text]))[0];

/** Loads the model at startup so the first upload doesn't wait for it. */
export async function warmUpEmbeddings() {
  const started = Date.now();
  await run(["warm up"]);
  console.log(`embedding model ready (${config.EMBEDDING_MODEL}) in ${Date.now() - started}ms`);
}
