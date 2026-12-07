# Central MXTECH (revenda): clientes, mensalidades, backups.
FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates tzdata \
 && apt-get clean
ENV TZ=America/Sao_Paulo NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund
COPY . .
RUN npx prisma generate && npm run build
ENV NODE_ENV=production PORT=3000
# versão (passada pelo ./vps/mxerp.sh): por último, para não refazer o build a cada commit
ARG MXERP_VERSAO="" MXERP_VERSAO_PR="" MXERP_CONSTRUIDO=""
ENV MXERP_VERSAO=$MXERP_VERSAO MXERP_VERSAO_PR=$MXERP_VERSAO_PR MXERP_CONSTRUIDO=$MXERP_CONSTRUIDO
EXPOSE 3000
CMD ["sh", "-c", "npx prisma migrate deploy && npx next start -p 3000"]
