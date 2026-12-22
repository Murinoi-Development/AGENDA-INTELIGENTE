FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY server server
COPY public public
RUN mkdir -p /app/data && chown node:node /app/data
USER node
ENV NODE_ENV=production PORT=3000 DB_PATH=/app/data/agenda.db
VOLUME /app/data
EXPOSE 3000
CMD ["node","--disable-warning=ExperimentalWarning","server/index.js"]
