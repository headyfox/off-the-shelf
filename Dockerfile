FROM node:24-alpine
WORKDIR /app
COPY package.json *.js ./
COPY public ./public
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 8095
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s CMD wget -qO /dev/null "http://127.0.0.1:${PORT:-8095}/api/health" || exit 1
# The app can only read its own folder and /data, only write to /data, and not start other programs.
CMD ["node", "--permission", "--allow-fs-read=/app", "--allow-fs-read=/data", "--allow-fs-write=/data", "server.js"]
