FROM node:24.24.0-bookworm-slim
WORKDIR /app
COPY server.mjs ./server.mjs
ENV WORKER_BIND=0.0.0.0
USER 1000:1000
EXPOSE 8787
CMD ["node", "--permission", "--allow-fs-read=/app/server.mjs", "/app/server.mjs"]
