#!/usr/bin/env bash
# Comando único para cuidar do MXERP na VPS. Rode da pasta do sistema (ex.: /opt/mxerp) como root:
#   ./vps/mxerp.sh ajuda
set -euo pipefail

VPS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RAIZ="$(dirname "$VPS")"
CLIENTES="$VPS/clientes"
GERADO="$VPS/gerado"
IMAGEM="mxerp:atual"
CENTRAL="$VPS/central"

verde() { printf '\033[32m%s\033[0m\n' "$*"; }
vermelho() { printf '\033[31m%s\033[0m\n' "$*" >&2; }
falhar() { vermelho "$*"; exit 1; }
segredo() { openssl rand -hex "${1:-24}"; }

dc() { docker compose --project-directory "$VPS" -f "$VPS/docker-compose.yml" -f "$GERADO/docker-compose.clientes.yml" "$@"; }
# Pelo operador da Central (MXERP_OPERADOR=1) o compose roda dentro de um contêiner do próprio projeto e é de
# outra versão que o da VPS: ele achava que todos os serviços tinham mudado e recriava tudo, inclusive o próprio
# operador, morrendo no meio e deixando Caddy, Central e sistemas parados (04/12, ao criar o 1º cliente pela Central).
# Lá dentro ele só cria/liga o que falta e nunca recria o que já existe.
# O /.dockerenv cobre o operador que ainda não foi reiniciado depois da versão que passou a exportar MXERP_OPERADOR
# (ele lê este script da pasta montada a cada tarefa, mas o operador.sh só quando reinicia). Só o operador roda
# este script dentro de um contêiner.
pela_central() { [ "${MXERP_OPERADOR:-}" = 1 ] || [ -f /.dockerenv ]; }
subir() { if pela_central; then dc up -d --no-recreate "$@"; else dc up -d "$@"; fi; }
psql_admin() { dc exec -T db psql -v ON_ERROR_STOP=1 -U postgres "$@"; }
valor() { grep -m1 "^$2=" "$CLIENTES/$1/cliente.env" 2>/dev/null | cut -d= -f2- || true; }
geral() { grep -m1 "^$1=" "$VPS/.env" 2>/dev/null | cut -d= -f2- || true; }
clientes() {
  # a MXTECH vai sempre primeiro (é quem testa as versões novas)
  local l="" f
  for f in "$CLIENTES"/*/cliente.env; do [ -f "$f" ] && l="$l$(basename "$(dirname "$f")")"$'\n'; done
  l=$(printf '%s' "$l" | sort)
  { echo "$l" | grep -x mxtech || true; echo "$l" | grep -vx mxtech || true; } | sed '/^$/d'
}
existe() { [ -f "$CLIENTES/$1/cliente.env" ] || falhar "Cliente '$1' não existe. Veja: ./vps/mxerp.sh status"; }

# memória em MB a partir de "768m", "2g", "1.5g", "1536"
em_mb() { awk -v v="$1" 'BEGIN{ n=v+0; u=tolower(substr(v,length(v))); if(u=="g") n*=1024; printf "%d", n }'; }

# Recursos do sistema de um cliente (cliente.env > vps/.env > padrão). A MXTECH é a casa: mais memória, mais CPU e
# prioridade quando a máquina aperta (cpu_shares), para um cliente da revenda nunca deixar o sistema dela lento.
#   MEMORIA=2g    memória máxima      CPUS=2    núcleos no máximo (a VPS tem 4)      PESO=1024    prioridade de CPU
#   PROCESSOS=2   quantos processos atendem o cliente. Cada processo do Node atende um pedido por vez: com dois, uma
#                 tela pesada de uma pessoa não segura a fila de todos. Sem PROCESSOS (nem PROCESSOS_POR_CLIENTE no
#                 vps/.env, para a revenda), sai da memória e dos núcleos: um processo para cada núcleo inteiro e
#                 para cada 1 GB, no máximo 4. A MXTECH (3 núcleos, 2,5 GB) fica com 2; a revenda padrão
#                 (1,5 núcleo, 1 GB) com 1, como sempre foi.
recursos() {
  local c=$1 mem cpus peso procs="" mb total
  if [ "$c" = mxtech ]; then mem=2560m; cpus=3; peso=2048
  else mem=$(geral MEMORIA_POR_CLIENTE); cpus=$(geral CPUS_POR_CLIENTE); peso=1024; procs=$(geral PROCESSOS_POR_CLIENTE); fi
  mem=$(valor "$c" MEMORIA | grep . || echo "${mem:-1g}")
  cpus=$(valor "$c" CPUS | grep . || echo "${cpus:-1.5}")
  peso=$(valor "$c" PESO | grep . || echo "$peso")
  procs=$(valor "$c" PROCESSOS | grep . || echo "$procs")
  mb=$(em_mb "$mem")
  procs=$(awk -v p="$procs" -v cpus="$cpus" -v mb="$mb" 'BEGIN{
    if (p ~ /^[0-9]+$/ && p+0 >= 1) n = p+0;
    else { n = int(cpus+0); m = int(mb/1024); if (m < n) n = m; if (n > 4) n = 4 }
    if (n < 1) n = 1; if (n > 8) n = 8; print n }')
  R_MEM=$mem; R_CPUS=$cpus; R_PESO=$peso; R_PROCS=$procs
  # memória do Node: 3/4 da do contêiner. Com mais de um processo, cada um pode chegar ao total menos 512 MB por
  # irmão (uma tarefa grande cabe num deles enquanto os outros estão no normal), nunca menos que a divisão igual.
  total=$(( mb * 3 / 4 ))
  R_HEAP=$(( total - 512 * (procs - 1) ))
  if [ "$R_HEAP" -lt $(( total / procs )) ]; then R_HEAP=$(( total / procs )); fi
}

# "app-c:3000 app-c:3001 ...": um endereço por processo do cliente
enderecos() {
  local c=$1 n=$2 i l=""
  for ((i = 0; i < n; i++)); do l="$l app-$c:$((3000 + i))"; done
  echo "${l# }"
}

gerar() {
  mkdir -p "$GERADO"
  local email; email=$(grep -m1 '^EMAIL_HTTPS=' "$VPS/.env" | cut -d= -f2- || true)
  {
    echo "# GERADO pelo ./vps/mxerp.sh — não edite (é refeito a cada mudança)"
    [ -n "$email" ] && printf '{\n\temail %s\n}\n' "$email"
    local dc_central; dc_central=$(geral DOMINIO_CENTRAL)
    if [ -n "$dc_central" ] && [ -f "$CENTRAL/central.env" ]; then
      printf '\n%s {\n\tencode zstd gzip\n\treverse_proxy central:3000\n}\n' "$dc_central"
    fi
    for c in $(clientes); do
      local dominios; dominios=$(valor "$c" DOMINIOS | tr ',' ' ')
      [ -z "$dominios" ] && continue
      echo
      echo "$dominios {"
      echo "	encode zstd gzip"
      if [ "$(valor "$c" SUSPENSO)" = "1" ]; then
        echo "	header Content-Type \"text/html; charset=utf-8\""
        echo "	respond \"<h2 style='font-family:sans-serif'>Sistema suspenso. Fale com a MXTECH.</h2>\" 503"
      else
        recursos "$c"
        if [ "$R_PROCS" -le 1 ]; then
          echo "	reverse_proxy app-$c:3000"
        else
          # Mais de um processo: cada pedido vai para o processo com menos pedidos em andamento (quem está preso
          # numa tela pesada não recebe o próximo). Se um deles estiver reiniciando, o pedido tenta o outro.
          # A conciliação fica sempre no primeiro: a análise do extrato é guardada na memória do processo, e
          # alternando entre dois ela seria refeita em cada um.
          local ends; ends=$(enderecos "$c" "$R_PROCS")
          printf '\t@conciliacao path /financeiro/conciliacao /financeiro/conciliacao/*\n'
          printf '\thandle @conciliacao {\n\t\treverse_proxy %s {\n\t\t\tlb_policy first\n\t\t\tlb_try_duration 5s\n\t\t\tlb_try_interval 250ms\n\t\t\tfail_duration 10s\n\t\t}\n\t}\n' "$ends"
          printf '\thandle {\n\t\treverse_proxy %s {\n\t\t\tlb_policy least_conn\n\t\t\tlb_try_duration 5s\n\t\t\tlb_try_interval 250ms\n\t\t\tfail_duration 10s\n\t\t}\n\t}\n' "$ends"
        fi
      fi
      echo "}"
    done
  } > "$GERADO/Caddyfile"
  {
    echo "# GERADO pelo ./vps/mxerp.sh — não edite (é refeito a cada mudança)"
    echo "services:"
    for c in $(clientes); do
      [ "$(valor "$c" SUSPENSO)" = "1" ] && continue
      recursos "$c"
      cat <<EOF
  app-$c:
    image: $IMAGEM
    restart: unless-stopped
    depends_on:
      db:
        condition: service_healthy
    env_file: ./clientes/$c/cliente.env
    volumes:
      - ./clientes/$c/certificados:/certificados:ro
    mem_limit: $R_MEM
    cpus: $R_CPUS
    cpu_shares: $R_PESO
EOF
      # o Node só usa o que o NODE_OPTIONS deixa (padrão ~1/4 da máquina, sem olhar o limite do contêiner):
      # sem NODE_OPTIONS no cliente.env, 3/4 da memória dele (ver recursos)
      printf '    environment:\n      PROCESSOS: "%s"\n' "$R_PROCS"
      if [ -z "$(valor "$c" NODE_OPTIONS)" ]; then printf '      NODE_OPTIONS: "--max-old-space-size=%s"\n' "$R_HEAP"; fi
      # quem comprime as respostas é o Caddy (encode, acima): comprime melhor e fora do processo do sistema.
      # MXERP_COMPRESSAO=next no cliente.env volta a compressão para o Next.
      if [ -z "$(valor "$c" MXERP_COMPRESSAO)" ]; then printf '      MXERP_COMPRESSAO: "proxy"\n'; fi
      cat <<EOF
    healthcheck:
      test: ["CMD", "node", "-e", "Promise.all([...Array($R_PROCS)].map((_,i)=>fetch('http://localhost:'+(3000+i)+'/api/saude').then(r=>{if(!r.ok)throw 0}))).then(()=>process.exit(0),()=>process.exit(1))"]
      interval: 15s
      timeout: 5s
      retries: 3
      start_period: 120s
EOF
    done
    # a MXTECH aparece na Central como cliente da casa (sem cobrança), para acompanhar os backups dela
    if [ -f "$CLIENTES/mxtech/cliente.env" ]; then
      printf '  central:\n    environment:\n      CLIENTE_ZERO_SLUG: mxtech\n      CLIENTE_ZERO_DOMINIO: "%s"\n' "$(valor mxtech DOMINIOS | cut -d, -f1)"
      # a NFS-e das mensalidades usa a configuração da VFX que está no MXERP da MXTECH (rotas /api/central/*,
      # protegidas pelo CRON_SECRET dela); "$" vira "$$" para o compose não tentar trocar por variável
      printf '      CLIENTE_ZERO_SEGREDO: "%s"\n' "$(valor mxtech CRON_SECRET | sed 's/\$/$$/g')"
    fi
  } > "$GERADO/docker-compose.clientes.yml"
  chmod 600 "$GERADO/docker-compose.clientes.yml"  # tem o segredo da MXTECH para a Central
  # compose não aceita "services:" vazio
  grep -q '^  [a-z]' "$GERADO/docker-compose.clientes.yml" || echo "services: {}" > "$GERADO/docker-compose.clientes.yml"
}

# Banco e usuário de cada cliente: cria os que faltam (criação interrompida entre gravar o cliente.env e criar o
# banco). Quem já tem não é tocado. A senha é a do DATABASE_URL do cliente.env.
garantir_bancos() {
  local c url senha
  subir db
  until dc exec -T db pg_isready -U postgres </dev/null >/dev/null 2>&1; do sleep 2; done
  for c in $(clientes); do
    [ "$(psql_admin -tAc "SELECT 1 FROM pg_database WHERE datname='$c'" </dev/null)" = 1 ] && continue
    url=$(valor "$c" DATABASE_URL); senha=${url#*://$c:}; senha=${senha%%@*}
    [ -n "$senha" ] && [ "$senha" != "$url" ] || { vermelho "Cliente $c sem banco e sem senha no cliente.env: confira à mão."; continue; }
    verde "Criando o banco que faltava para $c..."
    [ "$(psql_admin -tAc "SELECT 1 FROM pg_roles WHERE rolname='$c'" </dev/null)" = 1 ] \
      || psql_admin -c "CREATE ROLE \"$c\" LOGIN PASSWORD '$senha'" </dev/null
    psql_admin -c "CREATE DATABASE \"$c\" OWNER \"$c\"" </dev/null
    psql_admin -c "REVOKE ALL ON DATABASE \"$c\" FROM PUBLIC" </dev/null
  done
}

aplicar() {
  gerar
  garantir_bancos
  if pela_central; then
    subir
    # cliente suspenso some do compose: sem o --remove-orphans, tira o contêiner dele à mão
    for c in $(clientes); do [ "$(valor "$c" SUSPENSO)" = "1" ] && { docker rm -f "mxerp-app-$c-1" >/dev/null 2>&1 || true; }; done; true
  else
    dc up -d --remove-orphans
  fi
  recarregar_caddy
}

# Recarrega o Caddy sem derrubar: se o Caddyfile novo tiver erro, o Caddy segue com o anterior (antes reiniciava
# e, com erro no arquivo, tirava do ar todos os endereços).
recarregar_caddy() {
  if [ -z "$(dc ps -q caddy 2>/dev/null)" ]; then subir caddy; return; fi
  local erro
  erro=$(dc exec -T caddy caddy reload --config /etc/caddy/Caddyfile </dev/null 2>&1) && return 0
  vermelho "O Caddy não aceitou o Caddyfile novo e continua com o anterior:"
  echo "$erro" | tail -5 >&2
  return 1
}

esperar_saude() {
  local c=$1 i
  for i in $(seq 1 60); do
    local s; s=$(docker inspect -f '{{.State.Health.Status}}' "mxerp-app-$c-1" 2>/dev/null || echo "?")
    [ "$s" = healthy ] && return 0
    [ "$s" = unhealthy ] && return 1
    sleep 5
  done
  return 1
}

# Versão do código baixado: commit curto, nº do último PR juntado (da mensagem do merge "Merge pull request #183
# from ..." ou "Título (#183)") e datas em ISO. Sai como --build-arg para o docker build.
args_versao() {
  local commit pr data montada
  commit=$(git -C "$RAIZ" rev-parse --short HEAD 2>/dev/null || true)
  pr=$(git -C "$RAIZ" log -1 --first-parent --format=%s 2>/dev/null | grep -o '#[0-9]\+' | head -1 | tr -d '#' || true)
  data=$(git -C "$RAIZ" log -1 --format=%cI 2>/dev/null || true)
  montada=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  echo "--build-arg VERSAO_COMMIT=$commit --build-arg VERSAO_PR=$pr --build-arg VERSAO_DATA=$data --build-arg VERSAO_MONTADA=$montada"
}

# Versão gravada numa imagem ou contêiner (ou "sem versão" para o que foi montado antes de 07/12)
versao_imagem() {
  docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$1" 2>/dev/null | awk -F= '
    $1=="MXERP_VERSAO_COMMIT"{c=$2} $1=="MXERP_VERSAO_PR"{p=$2} $1=="MXERP_VERSAO_MONTADA"{m=$2}
    END{ if (c=="") { print "sem versão"; exit }
         s=(p!="" ? "PR #"p" · " : "") c
         if (m!="") { cmd="TZ=America/Sao_Paulo date -d "m" +\"%d/%m/%Y %H:%M\" 2>/dev/null"; cmd | getline q; close(cmd); if (q!="") s=s", montada em "q }
         print s }'
}

construir() {
  [ "${MXERP_SEM_BUILD:-}" = 1 ] && return 0  # só para testes: usa as imagens que já existem
  verde "Montando a versão nova do sistema e da Central (leva alguns minutos)..."
  docker image inspect "$IMAGEM" >/dev/null 2>&1 && docker tag "$IMAGEM" mxerp:anterior
  # a versão (commit, último PR juntado e quando foi montada) vai para dentro das imagens: aparece no menu do
  # usuário do sistema e da Central, e a Central mostra a de cada cliente
  local v; v=$(args_versao)
  # chave fixa das server actions (uma do sistema, outra da Central), gerada uma vez e guardada aqui na VPS: sem
  # ela o Next sorteia uma chave por build e o cache do webpack não serve para o build seguinte (ver Dockerfile)
  local k
  for k in mxerp central; do
    [ -s "$GERADO/chave-acoes-$k" ] || { (umask 077; openssl rand -base64 32 | tr -d '\n' > "$GERADO/chave-acoes-$k"); }
  done
  # shellcheck disable=SC2086
  docker build $v --secret id=chave_acoes,src="$GERADO/chave-acoes-mxerp" -t "$IMAGEM" "$RAIZ"
  # shellcheck disable=SC2086
  docker build $v --secret id=chave_acoes,src="$GERADO/chave-acoes-central" -t mxerp-central:atual "$RAIZ/central"
  # o operador só é montado na instalação (ele mesmo roda a atualização e não pode se trocar no meio)
  docker image inspect mxerp-operador:atual >/dev/null 2>&1 || docker build -t mxerp-operador:atual "$VPS/operador"
}

# Depois de um build que deu certo: limita o cache de build e apaga as imagens sem nome. Em 04/12 o cache tinha
# 55 GB e o disco da VPS estava em 81%. Não mexe em volumes (bancos, certificados do Caddy) nem nas imagens com nome
# (mxerp:atual, mxerp:anterior para voltar, central e operador).
# Até 13/12 apagava o cache inteiro (prune -af), e cada atualizar reinstalava ~2 GB de pacotes e recompilava a
# Central do zero. Agora fica até CACHE_BUILD (10 GB) do que foi usado por último: dependências, cache do npm e do
# webpack. Mais antigo que isso sai. O docker do operador (27) não conhece --max-used-space: usa --keep-storage.
CACHE_BUILD=${MXERP_CACHE_BUILD:-10gb}
limpar_docker() {
  [ "${MXERP_SEM_BUILD:-}" = 1 ] && return 0
  docker builder prune -af --max-used-space "$CACHE_BUILD" >/dev/null 2>&1 \
    || docker builder prune -af --keep-storage "$CACHE_BUILD" >/dev/null 2>&1 \
    || docker builder prune -af >/dev/null 2>&1 || true  # sem limite que funcione: apaga tudo, como antes
  docker system df --format '{{if eq .Type "Build Cache"}}Cache de build guardado: {{.Size}}{{end}}' 2>/dev/null | grep . || true
  docker image prune -f >/dev/null 2>&1 || true
  df -h / | tail -1 | awk '{print "Disco depois da limpeza: "$3" usados de "$2" ("$5")"}'
}

# Central MXTECH: banco "central", sistema de revenda e o operador que executa os pedidos dela na VPS
garantir_central() {
  grep -q '^RAIZ=' "$VPS/.env" || echo "RAIZ=$RAIZ" >> "$VPS/.env"
  grep -q '^DOMINIO_CENTRAL=' "$VPS/.env" || echo "DOMINIO_CENTRAL=${MXERP_DOMINIO_CENTRAL:-}" >> "$VPS/.env"
  [ -f "$CENTRAL/central.env" ] && return 0
  mkdir -p "$CENTRAL"
  local senha; senha=$(segredo)
  cat > "$CENTRAL/central.env" <<EOF
# Central MXTECH — gerado em $(date '+%d/%m/%Y %H:%M'). Não vai para o GitHub.
DATABASE_URL=postgresql://central:$senha@db:5432/central?schema=public
CRON_SECRET=$(segredo)
CHAVE_SEGREDOS=$(segredo 32)
URL_SISTEMAS_MODELO=http://app-{slug}:3000
PASTA_BACKUPS=/backups
TZ=America/Sao_Paulo
EOF
  chmod 600 "$CENTRAL/central.env"
  subir db
  until dc exec -T db pg_isready -U postgres </dev/null >/dev/null 2>&1; do sleep 2; done
  psql_admin <<EOF
CREATE ROLE central LOGIN PASSWORD '$senha';
CREATE DATABASE central OWNER central;
REVOKE ALL ON DATABASE central FROM PUBLIC;
EOF
  verde "Central criada."
}

cmd_instalar() {
  command -v docker >/dev/null || falhar "Docker não instalado. Rode antes: sudo ./vps/preparar-servidor.sh"
  if [ ! -f "$VPS/.env" ]; then
    read -rp "E-mail para os avisos do certificado HTTPS (Let's Encrypt): " email
    read -rp "Endereço da Central de revenda (ex.: central.mxtech.inf.br; vazio = depois): " MXERP_DOMINIO_CENTRAL
    cat > "$VPS/.env" <<EOF
# Configuração geral da VPS (gerada na instalação). Não vai para o GitHub.
DB_SENHA_ADMIN=$(segredo)
EMAIL_HTTPS=$email
# memória e núcleos máximos do sistema de cada cliente da revenda (a MXTECH tem 2,5 GB e 3 núcleos;
# para mudar um cliente só, ponha MEMORIA=, CPUS= ou PESO= no cliente.env dele)
MEMORIA_POR_CLIENTE=1g
CPUS_POR_CLIENTE=1.5
# banco (PostgreSQL): memória de cache e limite do contêiner (padrão para VPS de 8 GB)
BANCO_CACHE=1GB
BANCO_MEMORIA=3g
# dias que as cópias ficam na VPS
DIAS_BACKUP=30
# destino da cópia externa (rclone), ex.: b2:mxerp-backups — veja docs/instalar-vps.md
DESTINO_BACKUP=
# pasta do sistema (o operador da Central trabalha nela)
RAIZ=$RAIZ
# endereço da Central de revenda
DOMINIO_CENTRAL=$MXERP_DOMINIO_CENTRAL
EOF
    chmod 600 "$VPS/.env"
  fi
  mkdir -p "$CLIENTES" "$VPS/backups" "$VPS/rclone"
  gerar
  construir
  subir db
  until dc exec -T db pg_isready -U postgres </dev/null >/dev/null 2>&1; do sleep 2; done
  garantir_central
  if [ ! -f "$CLIENTES/mxtech/cliente.env" ]; then
    read -rp "Endereço do sistema da MXTECH (ex.: erp.mxtech.inf.br): " dominio
    echo "Se você já usa o MXERP no PC, abra C:\\mxerp\\.env e copie os valores abaixo (assim o Inter e os"
    echo "certificados A1 salvos continuam funcionando depois de trazer o banco). Se não usa, deixe em branco."
    read -rp "  CHAVE_SEGREDOS do PC: " chave
    read -rp "  CRON_SECRET do PC: " cron
    criar_cliente mxtech "$dominio" "${chave:-}" "${cron:-}"
  fi
  aplicar
  verde "Pronto. Confira: ./vps/mxerp.sh status"
  [ -n "$(geral DOMINIO_CENTRAL)" ] && verde "Central: https://$(geral DOMINIO_CENTRAL) (a primeira tela cria o administrador)"
  true
}

criar_cliente() {
  local c=$1 dominio=$2 chave=${3:-} cron=${4:-}
  [[ "$c" =~ ^[a-z][a-z0-9]{1,29}$ ]] || falhar "Nome do cliente: só letras minúsculas e números, começando com letra (ex.: jtecobio)."
  [ "$c" = postgres ] && falhar "Nome reservado."
  [ -f "$CLIENTES/$c/cliente.env" ] && falhar "Cliente '$c' já existe."
  [ -n "$dominio" ] || falhar "Informe o endereço (ex.: $c.mxerp.com.br)."
  local senha; senha=$(segredo)
  # Vindo do PC sem CHAVE_SEGREDOS: o PC cifrava com o CRON_SECRET, então a chave fica vazia (o sistema usa o CRON_SECRET).
  # Cliente novo: chave própria.
  if [ -z "$chave" ] && [ -z "$cron" ]; then chave=$(segredo 32); fi
  [ -z "$cron" ] && cron=$(segredo)
  mkdir -p "$CLIENTES/$c/certificados"
  cat > "$CLIENTES/$c/cliente.env" <<EOF
# Cliente $c — gerado em $(date '+%d/%m/%Y %H:%M'). Não vai para o GitHub.
DOMINIOS=$dominio
SUSPENSO=0
# horários das cópias automáticas deste cliente (HHMM separados por vírgula)
BACKUP_HORARIOS=${MXERP_HORARIOS:-0300,1230,1930}
# licença (plano, limites e cobrança) vem da Central; vazio = sem limites (a própria MXTECH)
CENTRAL_URL=${MXERP_LICENCA_TOKEN:+http://central:3000}
LICENCA_TOKEN=${MXERP_LICENCA_TOKEN:-}
DATABASE_URL=postgresql://$c:$senha@db:5432/$c?schema=public
CRON_SECRET=$cron
CHAVE_SEGREDOS=$chave
CERTIFICADO_A1_PATH=/certificados/certificado.pfx
CERTIFICADO_A1_SENHA=
TZ=America/Sao_Paulo
EOF
  chmod 600 "$CLIENTES/$c/cliente.env"
  subir db
  until dc exec -T db pg_isready -U postgres </dev/null >/dev/null 2>&1; do sleep 2; done
  psql_admin <<EOF
CREATE ROLE "$c" LOGIN PASSWORD '$senha';
CREATE DATABASE "$c" OWNER "$c";
REVOKE ALL ON DATABASE "$c" FROM PUBLIC;
EOF
  verde "Cliente $c criado ($dominio)."
}

cmd_novo_cliente() {
  [ $# -ge 2 ] || falhar "uso: ./vps/mxerp.sh novo-cliente NOME ENDERECO   (ex.: novo-cliente jtecobio jtecobio.mxerp.com.br)"
  criar_cliente "$1" "$2"
  aplicar
  # sem "no ar" a tarefa da Central fica com erro (antes saía OK mesmo com o sistema caído)
  esperar_saude "$1" || falhar "Subiu com erro. Veja: ./vps/mxerp.sh logs $1"
  verde "No ar: https://$2 — a primeira tela pede para criar o administrador."
}

# Termina uma criação interrompida (o cliente.env já existe): cria o banco se faltar, sobe o sistema e confere.
# (usa $1, não uma variável: os laços "for c" do gerar/aplicar trocariam o valor de um "local c" daqui)
cmd_completar_cliente() {
  existe "${1:?informe o cliente}"
  aplicar
  esperar_saude "$1" || falhar "Subiu com erro. Veja: ./vps/mxerp.sh logs $1"
  verde "No ar: https://$(valor "$1" DOMINIOS | cut -d, -f1)"
}

cmd_backup() {
  dc exec -T backup sh /scripts/backup-todos.sh manual "${1:-}"
}

cmd_restaurar() {
  [ $# -ge 2 ] || falhar "uso: ./vps/mxerp.sh restaurar CLIENTE ARQUIVO.dump"
  local c=$1 arq=$2; existe "$c"
  [ -f "$arq" ] || falhar "Arquivo não encontrado: $arq"
  local ok=${MXERP_CONFIRMAR:-}
  [ -n "$ok" ] || read -rp "Isto SUBSTITUI todos os dados de '$c' pelos do arquivo $(basename "$arq"). Digite RESTAURAR: " ok
  [ "$ok" = RESTAURAR ] || { echo "Cancelado."; exit 0; }
  verde "Cópia de segurança do estado atual antes de restaurar..."
  dc exec -T backup sh /scripts/backup-todos.sh antes-de-restaurar "$c"
  dc stop "app-$c"
  # derruba conexões e recria o banco vazio: a cópia entra limpa, com o cliente como dono de tudo
  psql_admin <<EOF
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$c';
DROP DATABASE "$c";
CREATE DATABASE "$c" OWNER "$c";
REVOKE ALL ON DATABASE "$c" FROM PUBLIC;
EOF
  docker cp "$arq" mxerp-db-1:/tmp/restaurar.dump
  dc exec -T db pg_restore -U postgres -d "$c" --no-owner --no-acl --role="$c" /tmp/restaurar.dump || vermelho "Avisos na restauração (normal se a cópia veio do PC). Confira o sistema."
  dc exec -T db rm -f /tmp/restaurar.dump
  dc up -d "app-$c"
  esperar_saude "$c" && verde "Restaurado e no ar." || vermelho "Restaurado, mas o sistema não subiu. Veja: ./vps/mxerp.sh logs $c"
}

cmd_limpar_movimento() {
  [ $# -ge 1 ] || falhar "uso: ./vps/mxerp.sh limpar-movimento CLIENTE [SERIE-DE-TESTE]  (ex.: limpar-movimento mxtech 10 apaga também as notas da série 10)"
  local c=$1 serie=${2:-}; existe "$c"
  [ -z "$serie" ] || [[ "$serie" =~ ^[0-9]+$ ]] || falhar "a série de teste é um número (ex.: 10)"
  sed -n '2,9p' "$VPS/scripts/limpar-movimento.sql" | sed 's/^-- \{0,1\}//'
  [ -z "$serie" ] || echo "SAEM TAMBÉM: as notas fiscais da série $serie (testes) e a numeração dela."
  local ok=${MXERP_CONFIRMAR:-}
  [ -n "$ok" ] || read -rp "Isto APAGA o movimento de '$c' (fica uma cópia antes). Digite LIMPAR: " ok
  [ "$ok" = LIMPAR ] || { echo "Cancelado."; exit 0; }
  verde "Cópia de segurança antes de limpar..."
  dc exec -T backup sh /scripts/backup-todos.sh antes-de-limpar "$c"
  psql_admin -d "$c" ${serie:+-v serie_teste="$serie"} < "$VPS/scripts/limpar-movimento.sql"
  verde "Pronto. Agora importe o backup do Gestão Click na tela Migração (simule antes)."
}
cmd_atualizar() {
  verde "Cópia de todos os bancos antes de atualizar..."
  cmd_backup || falhar "A cópia falhou: não atualizo."
  git -C "$RAIZ" pull --ff-only
  # O bash já leu este script inteiro antes do pull: sem isto, o resto da atualização rodava com as funções da
  # versão ANTERIOR do mxerp.sh (07/12: o PR #186 mudou o construir para gravar a versão nas imagens, e o 1º
  # atualizar montou tudo "sem versão"). Continua no script recém-baixado.
  exec "$VPS/mxerp.sh" atualizar-depois-do-pull
}

# 2ª metade do atualizar, já com o mxerp.sh baixado pelo git pull (não chamar direto)
cmd_atualizar_montar() {
  construir
  limpar_docker
  garantir_central
  gerar
  dc up -d --remove-orphans db caddy backup agendador central
  recarregar_caddy || true
  for c in $(clientes); do
    [ "$(valor "$c" SUSPENSO)" = "1" ] && continue
    echo "Atualizando $c..."
    dc up -d --no-deps "app-$c"
    if esperar_saude "$c"; then verde "  $c ok"; else
      vermelho "  $c NÃO subiu com a versão nova. Paro aqui; os próximos clientes continuam na versão anterior."
      vermelho "  Veja o erro: ./vps/mxerp.sh logs $c   |  voltar a cópia: ./vps/mxerp.sh restaurar $c vps/backups/$c/<arquivo>"
      exit 1
    fi
  done
  limpar_docker
  # rodando do terminal: o operador relê o operador.sh (pela Central não, ele mesmo está executando isto)
  pela_central || docker restart mxerp-operador-1 >/dev/null 2>&1 || true
  verde "Todos atualizados. Versão no ar: $(versao_imagem "$IMAGEM")"
}

cmd_status() {
  echo "Versão do sistema: $(versao_imagem "$IMAGEM")"
  echo "Código baixado:    $(git -C "$RAIZ" log -1 --format='%h %s' 2>/dev/null || echo '?')"
  echo
  printf '%-14s %-36s %-10s %-10s %-26s %s\n' CLIENTE ENDEREÇO SITUAÇÃO PROCESSOS "ÚLTIMO BACKUP" "VERSÃO NO AR"
  for c in $(clientes); do
    local s="suspenso"
    [ "$(valor "$c" SUSPENSO)" = "1" ] || s=$(docker inspect -f '{{.State.Health.Status}}' "mxerp-app-$c-1" 2>/dev/null || echo parado)
    local u; u=$(ls -1t "$VPS/backups/$c"/*.dump 2>/dev/null | head -1 | xargs -r basename || true)
    recursos "$c"
    local v="-"; docker inspect "mxerp-app-$c-1" >/dev/null 2>&1 && v=$(versao_imagem "mxerp-app-$c-1" | cut -d, -f1)
    printf '%-14s %-36s %-10s %-10s %-26s %s\n' "$c" "$(valor "$c" DOMINIOS)" "$s" "$R_PROCS" "${u:--}" "$v"
  done
  echo; df -h / | tail -1 | awk '{print "Disco: "$3" usados de "$2" ("$5")"}'
  free -h | awk '/Mem:/{print "Memória: "$3" usados de "$2}'
  uptime | sed 's/.*load average:/Carga (1, 5 e 15 min; 4 = os 4 núcleos cheios):/'
  echo; docker stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}' | sed 's/^mxerp-//'
}

# Só lê: o que está pesando agora (contêineres, banco, consultas lentas, tempo de cada tela, tabelas lidas inteiras).
# Com "zerar", o medidor de telas e os contadores de leitura do banco recomeçam depois de mostrar (para medir só o que vier a partir de agora).
cmd_diagnostico() {
  local zerar=""; [ "${1:-}" = zerar ] && zerar=zerar
  cmd_status
  echo; verde "Banco"
  psql_admin -At -c "select 'cache: '||current_setting('shared_buffers')||' | conexões: '||(select count(*) from pg_stat_activity)||' de '||current_setting('max_connections')" </dev/null
  echo; verde "Consultas rodando há mais de 2 segundos"
  psql_admin -c "select datname as banco, now()-query_start as tempo, left(regexp_replace(query,'\s+',' ','g'),120) as consulta from pg_stat_activity where state<>'idle' and now()-query_start > interval '2 seconds' order by 2 desc" </dev/null
  for c in $(clientes); do
    [ "$(valor "$c" SUSPENSO)" = "1" ] && continue
    echo; verde "$c: tempo de cada tela, por empresa (desde que o sistema dele subiu)"
    # o programa vai daqui (pasta do git) para dentro do contêiner: vale a versão baixada, mesmo antes do atualizar
    dc exec -T "app-$c" node --input-type=module - $zerar < "$VPS/scripts/desempenho.mjs" || echo "  (o sistema de $c não respondeu)"
    # Estes contadores não zeram quando o banco reinicia: somam desde a data mostrada. Depois de uma versão que
    # mexe em índices, "diagnostico zerar" recomeça a conta para aparecer só o comportamento novo.
    local desde; desde=$(psql_admin -d "$c" -At -c "select coalesce(to_char(stats_reset at time zone 'America/Sao_Paulo','DD/MM/YYYY HH24:MI'),'a criação do banco') from pg_stat_database where datname='$c'" </dev/null)
    echo; verde "$c: tabelas mais lidas sem índice (contando desde $desde)"
    # tabela pequena lida inteira é normal e barata (ex.: Sessao, configurações): o que pesa é "linhas por leitura" alto em tabela grande
    psql_admin -d "$c" -c "select relname as tabela, n_live_tup as linhas, seq_scan as leituras_inteiras, seq_tup_read as linhas_lidas, case when seq_scan > 0 then seq_tup_read / seq_scan else 0 end as linhas_por_leitura, idx_scan as pelo_indice, pg_size_pretty(pg_total_relation_size(relid)) as tamanho from pg_stat_user_tables order by seq_tup_read desc limit 12" </dev/null
    psql_admin -d "$c" -At -c "select 'acerto do cache: '||round(100.0*sum(blks_hit)/nullif(sum(blks_hit+blks_read),0),1)||'% (abaixo de 99% = falta memória no banco)' from pg_stat_database where datname='$c'" </dev/null
    if [ -n "$zerar" ]; then psql_admin -d "$c" -At -c "select pg_stat_reset()" </dev/null >/dev/null && echo "  [leituras do banco zeradas agora]"; fi
  done
}

cmd_auditoria_falsos() {
  # sem "apagar" só conta (não muda nada); com "apagar" pede confirmação e faz cópia antes
  local c=${1:-} modo=${2:-}
  if [ "$c" = apagar ]; then falhar "uso: ./vps/mxerp.sh auditoria-falsos CLIENTE apagar"; fi
  [ -z "$modo" ] || [ "$modo" = apagar ] || falhar "uso: ./vps/mxerp.sh auditoria-falsos [CLIENTE] [apagar]"
  [ -z "$c" ] || existe "$c"
  local sql="$VPS/scripts/auditoria-cadastros-falsos.sql" lista
  if [ -n "$c" ]; then lista=$c; else lista=$(clientes); fi
  local resumo="select case entidade when 'FormaPagamento' then 'forma de pagamento' when 'CategoriaFinanceira' then 'plano de contas' else 'conta bancária' end as cadastro, count(*) as registros_falsos, to_char(min(\"createdAt\") at time zone 'America/Sao_Paulo','DD/MM/YYYY') as primeiro, to_char(max(\"createdAt\") at time zone 'America/Sao_Paulo','DD/MM/YYYY') as ultimo from cadastros_falsos group by 1 order by 2 desc;"
  local total="select 'falsos: '||(select count(*) from cadastros_falsos)||' de '||(select count(*) from \"RegistroAuditoria\")||' registros de auditoria';"
  for x in $lista; do
    echo "== $x"
    { cat "$sql"; echo "$resumo"; echo "\\pset tuples_only on"; echo "$total"; } | psql_admin -q -d "$x"
  done
  if [ "$modo" != apagar ]; then echo "Nada foi apagado. Para apagar de um cliente: ./vps/mxerp.sh auditoria-falsos CLIENTE apagar"; return 0; fi
  local quantos; quantos=$({ cat "$sql"; echo "select count(*) from cadastros_falsos;"; } | psql_admin -q -At -d "$c")
  [ "$quantos" != 0 ] || { verde "Nenhum registro falso em '$c': nada a apagar."; return 0; }
  sed -n '2,7p' "$sql" | sed 's/^-- \{0,1\}//'
  local ok=${MXERP_CONFIRMAR:-}
  [ -n "$ok" ] || read -rp "Isto APAGA os registros falsos acima da auditoria de '$c' (fica uma cópia antes; o resto da auditoria não muda). Digite APAGAR: " ok
  [ "$ok" = APAGAR ] || { echo "Cancelado."; exit 0; }
  verde "Cópia de segurança antes de apagar..."
  dc exec -T backup sh /scripts/backup-todos.sh antes-de-limpar-auditoria "$c"
  # Além da cópia do banco (que o backup apaga depois de DIAS_BACKUP dias), os registros apagados ficam guardados
  # num arquivo próprio, que não é apagado sozinho: dá para abrir numa planilha ou devolver ao banco.
  local guardado; guardado="$VPS/backups/$c/auditoria-falsos-apagados-$(date +%Y%m%d-%H%M).csv.gz"
  mkdir -p "$VPS/backups/$c"
  { cat "$sql"; echo "\\copy (SELECT r.* FROM \"RegistroAuditoria\" r WHERE r.id IN (SELECT id FROM cadastros_falsos) ORDER BY r.\"createdAt\", r.id) TO STDOUT WITH (FORMAT csv, HEADER)"; } | psql_admin -q -d "$c" | gzip > "$guardado"
  [ "$(gzip -dc "$guardado" | wc -l)" -gt "$quantos" ] || falhar "Não consegui guardar os registros em $guardado: nada foi apagado."
  verde "Registros que vão ser apagados guardados em $guardado"
  { echo "BEGIN;"; cat "$sql"; echo "DELETE FROM \"RegistroAuditoria\" WHERE id IN (SELECT id FROM cadastros_falsos);"; echo "COMMIT;"; echo "VACUUM (ANALYZE) \"RegistroAuditoria\";"; } | psql_admin -q -d "$c" >/dev/null
  { cat "$sql"; echo "\\pset tuples_only on"; echo "$total"; } | psql_admin -q -d "$c"
  verde "Pronto: registros falsos apagados de '$c'."
}

cmd_suspender() { existe "$1"; sed -i 's/^SUSPENSO=.*/SUSPENSO=1/' "$CLIENTES/$1/cliente.env"; aplicar; verde "$1 suspenso (dados guardados)."; }
cmd_reativar() { existe "$1"; sed -i 's/^SUSPENSO=.*/SUSPENSO=0/' "$CLIENTES/$1/cliente.env"; aplicar; esperar_saude "$1" && verde "$1 reativado."; }

cmd_horarios() {
  existe "$1"; [[ "${2:-}" =~ ^[0-9]{4}(,[0-9]{4})*$ ]] || falhar "uso: ./vps/mxerp.sh horarios CLIENTE 0300,1230,1930"
  sed -i "s/^BACKUP_HORARIOS=.*/BACKUP_HORARIOS=$2/" "$CLIENTES/$1/cliente.env"
  verde "Backups de $1 às $2."
}

cmd_dominio() {
  existe "$1"; [[ "${2:-}" =~ ^[a-z0-9.,-]+$ ]] || falhar "uso: ./vps/mxerp.sh dominio CLIENTE endereco[,outro]"
  sed -i "s/^DOMINIOS=.*/DOMINIOS=$2/" "$CLIENTES/$1/cliente.env"
  aplicar
  verde "$1 agora responde em $2 (o HTTPS sai sozinho quando o DNS apontar para a VPS)."
}

cmd_admin() {
  [ $# -ge 3 ] || falhar 'uso: ./vps/mxerp.sh admin CLIENTE email@empresa.com.br "Nome"'
  existe "$1"; dc exec "app-$1" npm run usuario:admin -- "$2" "$3"
}

cmd_copia_externa() {
  case "${1:-}" in
    ligar) dc --profile externo up -d copia-externa; verde "Cópia externa ligada (de hora em hora)." ;;
    desligar) dc --profile externo stop copia-externa ;;
    configurar) docker run --rm -it -v "$VPS/rclone:/config/rclone" rclone/rclone:1.68 config ;;
    *) falhar "uso: ./vps/mxerp.sh copia-externa configurar|ligar|desligar" ;;
  esac
}

ajuda() {
  cat <<'EOF'
MXERP na VPS — comandos (rode como root na pasta do sistema):
  ./vps/mxerp.sh instalar                       primeira instalação (cria a MXTECH)
  ./vps/mxerp.sh status                         clientes, situação, último backup, disco, memória e CPU de cada parte
  ./vps/mxerp.sh diagnostico [zerar]            (só lê) o que está pesando: tempo de cada tela por empresa, banco, consultas lentas
                                                com "zerar", recomeça a contagem (tempos das telas e leituras do banco) depois de mostrar
  ./vps/mxerp.sh atualizar                      backup de todos + versão nova do GitHub, cliente por cliente (MXTECH primeiro)
  ./vps/mxerp.sh backup [CLIENTE]               cópia agora (de todos ou de um)
  ./vps/mxerp.sh restaurar CLIENTE ARQUIVO      volta uma cópia (também serve para trazer o banco do PC)
  ./vps/mxerp.sh limpar-movimento CLIENTE       apaga OS, vendas, contas e estoque (fica configuração, cadastros e notas)
  ./vps/mxerp.sh auditoria-falsos [CLIENTE]     (só lê) conta os "Cadastrou…" falsos da auditoria (erro antigo, já corrigido)
  ./vps/mxerp.sh auditoria-falsos CLIENTE apagar  apaga esses registros falsos (pede confirmação e faz cópia antes)
  ./vps/mxerp.sh novo-cliente NOME ENDERECO     cria um cliente com banco próprio
  ./vps/mxerp.sh completar-cliente NOME         termina uma criação interrompida (banco, sistema no ar)
  ./vps/mxerp.sh suspender|reativar CLIENTE     tira do ar / volta (os dados ficam)
  ./vps/mxerp.sh horarios CLIENTE 0300,1230     horários dos backups automáticos
  ./vps/mxerp.sh dominio CLIENTE ENDERECO       troca o endereço (pode ser domínio próprio do cliente)
  ./vps/mxerp.sh admin CLIENTE EMAIL "NOME"     cria ou redefine a senha de um administrador
  ./vps/mxerp.sh logs CLIENTE                   últimas mensagens do sistema do cliente
  ./vps/mxerp.sh copia-externa configurar|ligar|desligar
EOF
}

[ "$(id -u)" = 0 ] || falhar "Rode como root (sudo)."
mkdir -p "$GERADO"; [ -f "$GERADO/docker-compose.clientes.yml" ] || echo "services: {}" > "$GERADO/docker-compose.clientes.yml"
[ -f "$GERADO/Caddyfile" ] || : > "$GERADO/Caddyfile"
cmd=${1:-ajuda}; shift || true
case "$cmd" in
  instalar) cmd_instalar ;;
  status) cmd_status ;;
  diagnostico) cmd_diagnostico "$@" ;;
  atualizar) cmd_atualizar ;;
  atualizar-depois-do-pull) cmd_atualizar_montar ;;
  backup) cmd_backup "$@" ;;
  restaurar) cmd_restaurar "$@" ;;
  limpar-movimento) cmd_limpar_movimento "$@" ;;
  auditoria-falsos) cmd_auditoria_falsos "$@" ;;
  novo-cliente) cmd_novo_cliente "$@" ;;
  completar-cliente) cmd_completar_cliente "$@" ;;
  suspender) cmd_suspender "${1:?informe o cliente}" ;;
  reativar) cmd_reativar "${1:?informe o cliente}" ;;
  admin) cmd_admin "$@" ;;
  horarios) cmd_horarios "$@" ;;
  dominio) cmd_dominio "$@" ;;
  logs) existe "${1:?informe o cliente}"; dc logs --tail 100 "app-$1" ;;
  aplicar) aplicar ;;
  copia-externa) cmd_copia_externa "$@" ;;
  *) ajuda ;;
esac
