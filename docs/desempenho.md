# Desempenho: como medir e o que não desfazer

O sistema roda um Node por cliente, que atende todo mundo numa fila só. Tela lenta não é só a de quem abriu: enquanto o
servidor monta uma página pesada ou uma planilha, as outras esperam. Por isso toda tela, busca e relatório novo segue as
regras abaixo, e mudança de desempenho vem com número de antes e depois.

## Medir

1. Banco de teste com volume (nunca num banco de verdade):

   ```
   createdb mxerp_perf
   DATABASE_URL=postgresql://.../mxerp_perf npx prisma migrate deploy
   psql -v escala=10 -f scripts/volume-teste.sql postgresql://.../mxerp_perf
   ```

   `escala=1` é mais ou menos a MXTECH de dez/2026; `escala=10` são vários anos de uso. Os dados ficam espalhados em 36
   meses, com situações e baixas variadas. Dado irreal engana: com metade das OS "em aberto" o banco escolhe outro caminho.

2. Compilar o `main` e o branch (`npm run build`) e subir cada um numa porta (`next start -p 3100` / `-p 3200`), o
   "antes" num banco semeado sem as migrações novas e o "depois" no banco com elas (`vacuum analyze` nos dois).

3. `node scripts/medir-telas.mjs PORTA scripts/rotas-desempenho.txt saida.json 9` em cada porta. Sai, por tela: mediana
   do tempo, tamanho do HTML, número de consultas, tempo no banco e linhas lidas varrendo tabela inteira (por tabela).
   O cabeçalho do script diz o que o PostgreSQL de teste precisa ter ligado.

4. Conferir que a tela continua mostrando a mesma coisa (texto visível, totais, menus).

5. Consulta escrita à mão com data como parâmetro: repita pelo menos 9 vezes na mesma conexão e rode de novo com
   `?options=-c%20plan_cache_mode%3Dforce_generic_plan` no `DATABASE_URL`. Na sexta vez o PostgreSQL pode trocar para
   um plano que não olha os valores, e é esse que fica valendo em produção. Uma medida de 5 repetições não vê a troca
   (o lucro por venda do mês passava de 15 ms para 850 ms na sexta).

Na VPS, `./vps/mxerp.sh diagnostico` mostra o tempo de cada tela por empresa e as tabelas mais lidas sem índice. Os
contadores do banco somam desde a data mostrada (não zeram ao reiniciar): depois de atualizar para uma versão que mexe
em índices, rode `./vps/mxerp.sh diagnostico zerar` e olhe de novo depois de um dia de uso. Tabela pequena lida inteira
(sessões, configurações) é normal; o que pesa é "linhas por leitura" alto em tabela grande.

## Regras para código novo

**Consultas**

- Lista paginada busca só a página (`skip`/`take`) e termina a ordenação numa chave única (`id`), senão um registro
  repete ou some ao trocar de página.
- Total e soma dos cartões no banco (`aggregate`/`groupBy` com `_count` e `_sum` juntos), nunca trazendo as linhas.
- Filtro por data usa a coluna pura (`data >= X AND data < Y`). Conta em cima da coluna (`AT TIME ZONE`, `::date`,
  `lower()`, `coalesce()`) não usa índice: ponha junto um corte largo na coluna pura (ver `baseVendido` em
  `src/lib/relatorios/relatorios.ts`) ou crie o índice da expressão.
- Coluna que aparece em `where`, em `orderBy` de lista ou é chave de outra tabela (`...Id`) ganha `@@index`.
- Índice parcial (`WHERE status = 'ATIVA'`) só é usado quando o valor vai escrito na consulta. Pelo Prisma o valor de
  um enum vai como parâmetro e o banco ignora o índice: nesses casos a consulta é SQL escrito à mão
  (`osComPecaEmFalta` em `src/lib/estoque/reservas.ts`).
- Busca "digite para buscar" usa `wherePalavras`/`semAcento` (`src/lib/busca/palavras.ts`); a expressão tem índice de
  texto (pg_trgm) em produto (nome, código, código de barras) e pessoa (nome, fantasia). Mudou a expressão, mude o
  índice: `tests/desempenho-indices.test.ts` confere. Primeiro escolha os registros, depois calcule o resto (estoque,
  financeiro) só para eles (`consultarEstoque` em `src/lib/estoque/consultas.ts`).
- Busca das listas pelo cliente ou fornecedor: ache as pessoas antes (`pessoasDaBusca`/`daPessoa` em
  `src/lib/busca/pessoas.ts`) e filtre o documento pelos ids. Pelo nome direto na relação (`cliente: { nome: ... }`) o
  banco abre o cadastro do cliente de cada documento e compara o texto um por um.
- Valor de enum pelo Prisma vai como parâmetro convertido, e o banco não sabe qual é ao planejar: filtro por uma
  situação rara (poucos pendentes no meio de muitos concluídos) pode ler a tabela toda. Em consulta quente, SQL à mão
  com o valor escrito.
- O JIT do PostgreSQL fica desligado no banco (migração `indices_desempenho`): com consultas curtas ele custava mais
  que a consulta. Ao medir num banco novo, confira `SHOW jit`.
- Relatório que só mostra somas pede as somas ao banco (`docsVendidos`, `itensSomados`, `vendidoPorMes`,
  `vendidoPorGrupo`, `tempoOs` em `src/lib/relatorios/relatorios.ts`). Trazer linha por linha para somar no servidor
  custa mais na viagem e na montagem dos objetos do que na consulta: o histórico das OS de "Todos" levava 30 ms no
  banco e 500 ms para virar objeto.
- Em consulta de relatório, uma junção só entre as duas listas grandes (documentos e itens). O banco erra muito a
  quantidade de documentos de um período (a data passa pelo fuso) e, com duas listas calculadas para casar (por
  exemplo documentos de um lado e a soma dos itens do outro), pode refazer uma inteira para cada linha da outra:
  aconteceu, 70 s num relatório de 12 meses. Some por documento pelo índice (`LATERAL`) no período curto, ou junte
  uma vez e agrupe no período longo, como em `docsVendidos`.
- Nunca procurar numa lista dentro de um laço (`lista.filter(...)` para cada documento): monte um `Map` antes.

**Memória do processo**

- Um cliente pode rodar com mais de um processo (`PROCESSOS`, ver docs/instalar-vps.md). O que fica guardado em
  variável do módulo (sessão, permissões, lista de empresas, análise da conciliação) existe uma vez em cada processo.
- Guardou algo na memória que é esquecido quando o dado muda? Avise os outros processos: a função que esquece chama
  `avisarIrmaos("nome")` e o módulo registra `aoAvisoDosIrmaos("nome", esquecerAqui)` (`src/lib/processos/irmaos.ts`;
  modelos: `limparCacheSessoes`, `limparCachePermissoes`). Sem isso a pessoa grava, a tela seguinte cai no outro
  processo e mostra o valor antigo até a validade vencer.
- Número que precisa somar todos os processos (o medidor): `perguntarAosIrmaos`.
- Trava para "só um por vez" nunca na memória: no banco (`SELECT ... FOR UPDATE`), como as vendas e as OS já fazem.
- Memória cara de refazer e grande demais para viajar entre processos (a análise da conciliação): a tela fica
  presa a um processo só, pelo caminho, no Caddyfile gerado pelo `vps/mxerp.sh`.

**Telas**

- Relatório calcula totais e gráficos com tudo, mas a tabela desenha uma página (`paginar` em
  `src/components/ui/Paginacao.tsx`). "Todo o período" numa tela só chegava a 47 MB e 10 s.
- Menu ⋮ de linha é componente `"use client"` que recebe só dados curtos (modelos: `MenuOs`, `MenuVenda`,
  `MenuConta`). Montado no servidor, o menu inteiro vai em todas as linhas mesmo fechado.
- Link sempre de `@/components/Link` (sem pré-carregamento), nunca `next/link`.
- Datas e valores: use `src/lib/ui/format.ts`. `toLocaleString` com opções também está acelerado no servidor inteiro
  (`src/lib/desempenho/formatadores.ts`), mas no navegador não.

**Planilhas e arquivos grandes**

- Exportação para Excel usa `src/lib/exportar/planilha.ts`, que escreve em fluxo e devolve a vez ao servidor a cada
  500 linhas. Montar a planilha inteira de uma vez parava todas as outras telas por segundos.

## Busca em lista que não cabe na tela

Busca tem que olhar a lista inteira, no banco, e não só as linhas que a tela carregou: senão o que é antigo "some".
Modelo: `buscarConciliadas` (`lib/financeiro/conciliados`), que devolve os ids das mais recentes que casam e o total
achado; a tela avisa quando achou mais do que mostra. Para achar "João" por "joao" sem trocar os acentos de cada
linha (o `translate` custava mais que a consulta inteira), `padroesDaBusca` monta um LIKE barato e uma expressão
regular com as variantes de cada letra. Teste de referência: a busca no banco tem que dar o mesmo que a regra da
tela aplicada em todas as linhas (`tests/conciliacao.test.ts`).

## Esperar com progresso à vista

Esperar sem sinal nenhum parece travamento. O que já existe e deve ser usado em tela ou ação nova que demore:

- **Qualquer espera pelo servidor**: nada a fazer. `ProgressoNavegacao` (na raiz do sistema) mostra a faixa fina no
  topo depois de 120 ms e a barra com texto depois de 700 ms. Ele cobre sozinho:
  - links (`components/Link`), buscas e filtros (formulário GET) e trocas de tela feitas pelo programa
    (`router.push`, `router.refresh`): barra "Carregando dados…";
  - ações do servidor (gravar, importar, emitir, sincronizar): barra "Processando…". Só conta a ação que veio de um
    clique, tecla ou envio nos últimos 2 s; consulta automática (o Pix do PDV perguntando se pagou) não acende nada.
- **Arquivo gerado na hora** (planilha, exportação, .zip): ponha `data-baixar="a planilha"` no link. O arquivo é
  buscado com a barra "Gerando a planilha…" e salvo no fim; sem isso o navegador fica parado até o servidor terminar.
  Arquivo que já existe pronto (anexo, XML, PDF de boleto) não precisa.
- **Ação em lote** (várias linhas de uma vez): envie em partes e mostre a conta de verdade com `BarraProgresso`.
  Modelo: confirmar várias linhas na conciliação (`confirmarEmPartes` em `lib/financeiro/loteConciliacao`): a
  primeira parte é pequena para a barra andar logo, o tamanho se ajusta para cada parte levar perto de 1 s, só a
  última manda a tela se atualizar, e se uma parte falhar o que já foi feito continua feito.
- **Lote que depende de fora** (prefeitura, SEFAZ, banco: segundos por item): um pedido por item, com
  `rodarUmPorVez` (`lib/ui/umPorVez`) e a conta na tela. Pronto para usar: `FormSelecao` com `cada={acaoDeUmItem}`
  (modelo: Gerar NFS-e das OS marcadas) e `BotaoUmPorVez` (modelo: dar ciência nas notas recebidas). A ação de um
  item não chama `revalidatePath` da lista: a tela se atualiza uma vez, no fim.
- **Tela que já mostra o próprio progresso** (os dois modelos acima, o painel das abas da conciliação): chame
  `navegando.calar()` enquanto ele estiver na tela, para a barra geral não aparecer junto.
- **Lista grande que precisa aparecer inteira** (sem páginas): mande a primeira parte com a tela e busque o resto em
  partes, com `BarraProgresso` mostrando a conta de verdade ("400 de 1.189 linhas"). Modelo: mês inteiro da aba
  Conciliados (`TabelaConciliados` + rota `financeiro/conciliacao/conciliados`). Continue a partir da última linha
  recebida, não de uma posição, e não use o `cursor` do Prisma (devolve vazio se a linha de referência sair do filtro).
- **Quando o servidor não informa o andamento**: `BarraCarregando`, que anda pelo tempo e mostra as etapas.
- **Não use `loading.tsx` nem `<Suspense>` em volta de uma tela que tem ações** (formulários que gravam e continuam
  na mesma tela). Na conciliação isso fazia a tela não se atualizar sozinha depois de "desfazer": a resposta vinha
  certa do servidor e a lista e os números continuavam os antigos até recarregar a página.

## Tempo do build (atualizar da VPS)

Medido em 13/12 (4 núcleos), só a imagem do sistema: **226 s → 63 s** quando só o código muda; a Central, quando
não muda, **80 s → 1 s**. O que pesava e o que ficou:

- O `limpar_docker` apagava o cache de build inteiro (`prune -af`, desde 04/12): todo atualizar reinstalava ~2 GB de
  pacotes do sistema e da Central e recompilava tudo. Agora guarda até 10 GB (`MXERP_CACHE_BUILD`) do mais recente.
- O `npm ci` vinha depois de `COPY prisma`: toda migração nova reinstalava os pacotes. Agora só o package-lock conta.
- O cache do webpack (`.next/cache`) fica num cache do BuildKit, fora da imagem (imagem 3,4 → 1,9 GB). Dentro do
  Docker o Next sorteia a chave das server actions a cada build e essa chave entra na versão do cache, que era
  descartado sempre. O `vps/mxerp.sh` passa uma chave fixa (`vps/gerado/chave-acoes-*`) como segredo do build.
- Lint e tipos (~45 s) saíram do build do Docker (`MXERP_BUILD_SEM_VERIFICAR=1`) e rodam no GitHub em cada PR
  (`.github/workflows/verificar.yml`). Antes de abrir PR, continuar rodando `npx tsc --noEmit -p .` e `npx eslint src`.
