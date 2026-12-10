import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import { config } from "./config.js";
import { pool } from "./db.js";
import { migrate } from "./migrate.js";
import { authRouter, requireAuth } from "./auth.js";
import { documentsRouter } from "./routes/documents.js";
import { chatRouter } from "./routes/chat.js";
import { failInterruptedJobs } from "./ingest/pipeline.js";
import { errorHandler } from "./lib/http.js";
import { warmUpEmbeddings } from "./lib/embeddings.js";

async function main() {
  await migrate();
  await failInterruptedJobs();

  const app = express();
  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(cors({ origin: config.WEB_ORIGIN.split(","), credentials: true }));
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  app.get("/health", async (_req, res) => {
    await pool.query("SELECT 1");
    res.json({ ok: true });
  });

  app.use("/auth", authRouter);
  app.use("/documents", requireAuth, documentsRouter);
  app.use("/conversations", requireAuth, chatRouter);
  app.use((_req, res) => {
    res.status(404).json({ error: "Not found." });
  });
  app.use(errorHandler);

  app.listen(config.PORT, () => console.log(`API listening on :${config.PORT}`));
  warmUpEmbeddings().catch((err) => console.error("Could not load the embedding model:", err.message));
}

main().catch((err) => {
  console.error("Failed to start:", err);
  process.exit(1);
});
