# MXERP: imagem única com o sistema (Next.js) e as ferramentas de linha de comando (migração, criar admin).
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
# versão (commit, PR, data) gravada pelo ./vps/mxerp.sh atualizar: aparece no menu do usuário e no /api/saude.
# Fica depois do build para não refazer nada quando só ela muda.
ARG VERSAO_COMMIT="" VERSAO_PR="" VERSAO_DATA="" VERSAO_MONTADA=""
ENV MXERP_VERSAO_COMMIT=$VERSAO_COMMIT MXERP_VERSAO_PR=$VERSAO_PR MXERP_VERSAO_DATA=$VERSAO_DATA MXERP_VERSAO_MONTADA=$VERSAO_MONTADA
EXPOSE 3000
# aplica as migrações do banco e sobe o sistema (um processo, ou vários com PROCESSOS=2: ver scripts/iniciar.mjs)
CMD ["sh", "-c", "npx prisma migrate deploy && exec node scripts/iniciar.mjs"]
