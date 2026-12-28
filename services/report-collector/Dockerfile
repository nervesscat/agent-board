# The report collector (services/report-collector). Built from the repository root, because it runs the
# desktop app's report module (desktop/app/reports.mjs) that the board shares: compose.yml sets the context.
# Node 24 has node:sqlite built in, so the image needs no native build.
FROM node:24-alpine

WORKDIR /app
COPY desktop/app/reports.mjs /app/desktop/app/reports.mjs
COPY services/report-collector /app/services/report-collector

# Data (the reports database) lives in a volume, owned by the non-root user.
RUN mkdir -p /data && chown -R node:node /data
ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data
USER node
VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1

# The heap is capped so the process fits the container's 64 MB (compose.yml mem_limit): the heap is small because
# reports are bounded (64 KB each) and the store lives in SQLite on disk.
CMD ["node", "--max-old-space-size=40", "services/report-collector/server.mjs"]
