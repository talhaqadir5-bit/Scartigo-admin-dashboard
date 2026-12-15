# Build the React site
FROM node:20-alpine AS web
WORKDIR /app/client
COPY client/package*.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

# Run API + serve the built site
FROM node:20-alpine
ENV NODE_ENV=production DATA_DIR=/data
WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci --omit=dev
COPY server/ ./
COPY --from=web /app/client/dist /app/client/dist
RUN mkdir -p /data && chown -R node:node /data /app
USER node
EXPOSE 4000
VOLUME /data
HEALTHCHECK CMD wget -qO- http://localhost:4000/api/health || exit 1
CMD ["node", "src/index.js"]
