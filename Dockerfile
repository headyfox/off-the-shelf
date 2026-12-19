FROM node:24-alpine
WORKDIR /app
COPY package.json server.js picker.js ./
COPY public ./public
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 8095
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s CMD wget -qO /dev/null "http://127.0.0.1:${PORT:-8095}/api/health" || exit 1
CMD ["node", "server.js"]
