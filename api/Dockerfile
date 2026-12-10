FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev
# Download the embedding model at build time so the app works offline afterwards
# and the first upload doesn't wait for a download.
ENV MODEL_CACHE_DIR=/app/.models
RUN node -e "import('@huggingface/transformers').then(async ({ env, pipeline }) => { env.cacheDir = process.env.MODEL_CACHE_DIR; await pipeline('feature-extraction', 'Xenova/bge-small-en-v1.5', { dtype: 'fp32' }); })"

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production MODEL_CACHE_DIR=/app/.models
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/.models ./.models
COPY package.json ./
USER node
EXPOSE 4000
CMD ["node", "dist/index.js"]
