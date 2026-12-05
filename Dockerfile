FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production \
    BWE_HOST=0.0.0.0 \
    BWE_PORT=8080 \
    BWE_DATA_DIR=/data
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8080/.well-known/agent.json >/dev/null || exit 1
CMD ["node", "server/index.js"]
