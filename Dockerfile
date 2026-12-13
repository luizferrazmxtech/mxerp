# MXERP: imagem única com o sistema (Next.js) e as ferramentas de linha de comando (migração, criar admin).
FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates tzdata \
 && apt-get clean
ENV TZ=America/Sao_Paulo NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
# Só os arquivos de pacotes antes do npm ci: a camada das dependências (~1 GB) fica no cache do Docker e só refaz
# quando o package-lock muda. Antes a pasta prisma vinha junto, e toda migração nova reinstalava tudo.
# O cache do npm (/root/.npm) fica guardado entre builds: quando o lock muda, baixa só o que mudou.
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY . .
# MXERP_BUILD_SEM_VERIFICAR: o lint e a checagem de tipos rodam no GitHub (.github/workflows/verificar.yml) em
# cada PR, e não de novo aqui (eram ~45 s do build). Um aviso de lint também não trava mais a atualização.
# /app/.next/cache guarda o que o webpack já compilou: o build seguinte só recompila o que mudou. Para o cache
# valer, a chave das server actions tem que ser a mesma em todo build (dentro do Docker o Next sorteia uma nova a
# cada vez e o webpack descarta o cache inteiro). O ./vps/mxerp.sh passa a chave guardada em vps/gerado como
# segredo do build; sem ela (docker compose up --build direto) funciona igual, só sem aproveitar o cache.
RUN --mount=type=cache,id=mxerp-next,target=/app/.next/cache \
    --mount=type=secret,id=chave_acoes \
    export NEXT_SERVER_ACTIONS_ENCRYPTION_KEY="$(cat /run/secrets/chave_acoes 2>/dev/null)"; \
    npx prisma generate && MXERP_BUILD_SEM_VERIFICAR=1 npm run build
ENV NODE_ENV=production PORT=3000
# versão (commit, PR, data) gravada pelo ./vps/mxerp.sh atualizar: aparece no menu do usuário e no /api/saude.
# Fica depois do build para não refazer nada quando só ela muda.
ARG VERSAO_COMMIT="" VERSAO_PR="" VERSAO_DATA="" VERSAO_MONTADA=""
ENV MXERP_VERSAO_COMMIT=$VERSAO_COMMIT MXERP_VERSAO_PR=$VERSAO_PR MXERP_VERSAO_DATA=$VERSAO_DATA MXERP_VERSAO_MONTADA=$VERSAO_MONTADA
EXPOSE 3000
# aplica as migrações do banco e sobe o sistema (um processo, ou vários com PROCESSOS=2: ver scripts/iniciar.mjs)
CMD ["sh", "-c", "npx prisma migrate deploy && exec node scripts/iniciar.mjs"]
