# Image de production légère pour le backend.
FROM node:22-slim

# Dépendances natives éventuelles (better-sqlite3).
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev && npm cache clean --force

COPY . .

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

# Le volume /app/data permet de persister SQLite sur un hébergeur avec disque.
VOLUME ["/app/data"]

CMD ["node", "src/server.js"]
