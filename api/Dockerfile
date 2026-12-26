# Built from the repository root, because the API also serves the 3D part and the workbook template.
FROM node:22-alpine AS build
WORKDIR /app
COPY api/package.json api/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY api/tsconfig.json api/tsconfig.build.json ./
COPY api/src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production ASSETS_DIR=/data/assets SAMPLES_DIR=/data/samples
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY api/package.json ./
COPY assets /data/assets
COPY docs-service/samples /data/samples
USER node
EXPOSE 4000
CMD ["node", "dist/main.js"]
