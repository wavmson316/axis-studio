FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production \
    PORT=5186 \
    HOST=0.0.0.0 \
    ALLOW_ANY_HOST=1 \
    TRIAL_DIR=/app/data

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY public ./public
COPY demo/300sl ./demo/300sl
COPY server.mjs application.mjs updates.mjs update-public.pem seed.mjs wire.mjs ./

RUN mkdir -p /app/data
EXPOSE 5186

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:5186/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.mjs"]
