# Build from the repository root with --target web, users, equipment, or loans.
# The locked ZXing library requires Node.js 24 or newer.
FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS node-base

FROM node-base AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY services/users/package.json services/users/
COPY services/equipment/package.json services/equipment/
COPY services/loans/package.json services/loans/
COPY packages/contracts/package.json packages/contracts/
COPY packages/internal-auth/package.json packages/internal-auth/
RUN npm ci --no-audit --no-fund

FROM dependencies AS workspace-build
ENV NEXT_TELEMETRY_DISABLED=1
COPY apps/ apps/
COPY services/ services/
COPY packages/ packages/
RUN npm run build:packages

FROM workspace-build AS web-build
# Public Supabase project settings only. Next.js embeds them during next build.
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
RUN if [ -z "$NEXT_PUBLIC_SUPABASE_URL" ] || [ -z "$NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY" ]; then \
      echo 'Web build requires NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY' >&2; \
      exit 1; \
    fi && npm run build --workspace=@unitrack/web

FROM workspace-build AS users-build
RUN npm run build --workspace=@unitrack/users

FROM workspace-build AS equipment-build
RUN npm run build --workspace=@unitrack/equipment

FROM workspace-build AS loans-build
RUN npm run build --workspace=@unitrack/loans

FROM node-base AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0
# UID and GID 1000 belong to the base image's node user.
USER 1000:1000

FROM runtime AS web
COPY --from=web-build --chown=1000:1000 /app/apps/web/.next/standalone/ ./
COPY --from=web-build --chown=1000:1000 /app/apps/web/.next/static/ apps/web/.next/static/
COPY --from=web-build --chown=1000:1000 /app/apps/web/public/ apps/web/public/
ENV PORT=3000
EXPOSE 3000
CMD ["node", "apps/web/server.js"]

FROM runtime AS users
COPY --from=users-build --chown=1000:1000 /app/services/users/.next/standalone/ ./
COPY --from=users-build --chown=1000:1000 /app/services/users/.next/static/ services/users/.next/static/
ENV PORT=3001
EXPOSE 3001
CMD ["node", "services/users/server.js"]

FROM runtime AS equipment
COPY --from=equipment-build --chown=1000:1000 /app/services/equipment/.next/standalone/ ./
COPY --from=equipment-build --chown=1000:1000 /app/services/equipment/.next/static/ services/equipment/.next/static/
ENV PORT=3002
EXPOSE 3002
CMD ["node", "services/equipment/server.js"]

FROM runtime AS loans
COPY --from=loans-build --chown=1000:1000 /app/services/loans/.next/standalone/ ./
COPY --from=loans-build --chown=1000:1000 /app/services/loans/.next/static/ services/loans/.next/static/
ENV PORT=3003
EXPOSE 3003
CMD ["node", "services/loans/server.js"]
