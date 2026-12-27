FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 DATA_DIR=/data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
COPY island.json village.config.json ./
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 4600
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.ts"]
