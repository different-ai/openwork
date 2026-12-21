FROM node:24.24.0-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends \
    lsof xvfb xauth x11-utils libnss3-tools libgtk-3-0 libasound2 libgbm1 \
    libnotify4 libxss1 fonts-liberation unzip zip && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@11.4.0 bun@1.3.14
USER node
WORKDIR /home/node
RUN mkdir -p .cache .local/share/pnpm
ENV CI=true ELECTRON_DISABLE_SANDBOX=1
CMD set -e; \
    git init -q repo; cd repo; \
    git index-pack --stdin; \
    echo "$SMOKE_SHA" > .git/shallow; \
    git checkout -q --detach "$SMOKE_SHA"; \
    pnpm install --frozen-lockfile --prefer-offline; \
    pnpm --dir evals install --frozen-lockfile --prefer-offline; \
    pnpm --filter openwork-server build; \
    for flavor in enterprise public; do \
      node apps/desktop/scripts/packaged-smoke.mjs --server-built --flavor "$flavor"; \
    done
