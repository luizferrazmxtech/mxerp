-- Índices para as telas não lerem a tabela inteira a cada abertura (medido com 10x o volume da MXTECH; docs/desempenho.md).
-- Primeira parte: índices comuns (estão no schema.prisma). Segunda: parciais, de expressão e de busca por texto, que
-- o Prisma não descreve (como o OsTrabalho_aberto_key) e por isso só existem aqui.

-- CreateIndex
CREATE INDEX "AjusteEstoqueItem_produtoId_idx" ON "AjusteEstoqueItem"("produtoId");

-- CreateIndex
CREATE INDEX "InventarioItem_produtoId_idx" ON "InventarioItem"("produtoId");

-- CreateIndex
CREATE INDEX "Lancamento_categoriaId_idx" ON "Lancamento"("categoriaId");

-- CreateIndex
CREATE INDEX "Lancamento_origemId_idx" ON "Lancamento"("origemId");

-- CreateIndex
CREATE INDEX "MovimentoEstoque_localId_createdAt_idx" ON "MovimentoEstoque"("localId", "createdAt");

-- CreateIndex
CREATE INDEX "MovimentoEstoque_createdAt_idx" ON "MovimentoEstoque"("createdAt");

-- CreateIndex
CREATE INDEX "NotaFiscal_emitidaEm_idx" ON "NotaFiscal"("emitidaEm");

-- CreateIndex
CREATE INDEX "NotaFiscal_createdAt_idx" ON "NotaFiscal"("createdAt");

-- CreateIndex
CREATE INDEX "NotaFiscal_origemId_idx" ON "NotaFiscal"("origemId");

-- CreateIndex
CREATE INDEX "Orcamento_vendaId_idx" ON "Orcamento"("vendaId");

-- CreateIndex
CREATE INDEX "Orcamento_osId_idx" ON "Orcamento"("osId");

-- CreateIndex
CREATE INDEX "OrcamentoItem_produtoId_idx" ON "OrcamentoItem"("produtoId");

-- CreateIndex
CREATE INDEX "OrcamentoServico_servicoId_idx" ON "OrcamentoServico"("servicoId");

-- CreateIndex
CREATE INDEX "OrdemServico_entrada_idx" ON "OrdemServico"("entrada");

-- CreateIndex
CREATE INDEX "OrdemServico_saida_idx" ON "OrdemServico"("saida");

-- CreateIndex
CREATE INDEX "OrdemServico_juntadaEmId_idx" ON "OrdemServico"("juntadaEmId");

-- CreateIndex
CREATE INDEX "OsItemServico_servicoId_idx" ON "OsItemServico"("servicoId");

-- CreateIndex
CREATE INDEX "Produto_gtin_idx" ON "Produto"("gtin");

-- CreateIndex
CREATE INDEX "Sessao_expira_idx" ON "Sessao"("expira");

-- CreateIndex
CREATE INDEX "TransacaoBancaria_contaBancariaId_data_idx" ON "TransacaoBancaria"("contaBancariaId", "data");

-- CreateIndex
CREATE INDEX "TransferenciaEstoqueItem_produtoId_idx" ON "TransferenciaEstoqueItem"("produtoId");

-- CreateIndex
CREATE INDEX "Venda_data_idx" ON "Venda"("data");

-- CreateIndex
CREATE INDEX "Venda_juntadaEmId_idx" ON "Venda"("juntadaEmId");

-- CreateIndex
CREATE INDEX "Venda_caixaId_idx" ON "Venda"("caixaId");

-- CreateIndex
CREATE INDEX "VendaItemServico_servicoId_idx" ON "VendaItemServico"("servicoId");

-- Contas em aberto são poucas perto do total (o resto já foi baixado): cartões do início e do financeiro, "atrasado"
-- do fluxo de caixa e avisos leem só elas.
CREATE INDEX "Lancamento_aberto_idx" ON "Lancamento"("tipo", "vencimento") WHERE "pagoEm" IS NULL;

-- Saldo das contas bancárias = saldo inicial + tudo o que já foi baixado na conta. A soma lê só este índice (conta,
-- data, tipo e valor pago) em vez da tabela inteira; também serve o "saldo anterior" do fluxo de caixa.
CREATE INDEX "Lancamento_saldo_idx" ON "Lancamento"("contaBancariaId", "pagoEm") INCLUDE ("tipo", "valorPago") WHERE "pagoEm" IS NOT NULL;

-- A tabela de reservas guarda para sempre as já baixadas/liberadas; as telas só querem as ativas (reservado por
-- produto e local) e, das ativas, as que estão em falta (sem local): OS/vendas com peça faltando.
CREATE INDEX "Reserva_ativa_idx" ON "Reserva"("produtoId", "localId") INCLUDE ("quantidade") WHERE "status" = 'ATIVA';
CREATE INDEX "Reserva_falta_idx" ON "Reserva"("origemTipo", "origemId") WHERE "status" = 'ATIVA' AND "localId" IS NULL;

-- Centros de custo já usados (lista do filtro e dos formulários): só os documentos que têm um.
CREATE INDEX "Venda_centroCusto_idx" ON "Venda"("centroCusto") WHERE "centroCusto" IS NOT NULL;
CREATE INDEX "OrdemServico_centroCusto_idx" ON "OrdemServico"("centroCusto") WHERE "centroCusto" IS NOT NULL;
CREATE INDEX "Orcamento_centroCusto_idx" ON "Orcamento"("centroCusto") WHERE "centroCusto" IS NOT NULL;
CREATE INDEX "Compra_centroCusto_idx" ON "Compra"("centroCusto") WHERE "centroCusto" IS NOT NULL;

-- OS conta como vendida na data de saída (ou de entrada, sem saída): início, DRE e relatórios filtram por ela.
CREATE INDEX "OrdemServico_saida_entrada_idx" ON "OrdemServico"((COALESCE("saida", "entrada")));
-- OS com o Google Agenda pendente (o agendador e a tela da agenda procuram a cada vez; quase nunca há alguma)
CREATE INDEX "OrdemServico_googlePendente_idx" ON "OrdemServico"("agendaInicio") WHERE "googlePendente";
-- compra já lançada de uma nota recebida (pela chave da NF-e)
CREATE INDEX "Compra_chaveNfe_idx" ON "Compra"("chaveNfe") WHERE "chaveNfe" IS NOT NULL;
-- produtos com estoque mínimo preenchido (são poucos): "estoque baixo" do início e da tela de estoque
CREATE INDEX "Produto_minimo_idx" ON "Produto"("id") WHERE "estoqueMinimo" > 0 AND "ativo" AND "controlaEstoque";
-- leitor de código de barras nas buscas de produto (compara em minúsculas)
CREATE INDEX "Produto_gtin_lower_idx" ON "Produto"((lower("gtin")));

-- Busca "digite para buscar" de produto e de cliente/fornecedor (cada tecla digitada no PDV, na venda, na OS…):
-- procura palavras no meio do texto, sem acento. Sem índice lê o cadastro inteiro a cada tecla; com o pg_trgm
-- (extensão que vem com o PostgreSQL) acha direto. A expressão tem de ser IGUAL à de src/lib/busca/palavras.ts
-- (semAcento); tests/desempenho-indices.test.ts confere. Se a extensão não puder ser criada (banco sem permissão),
-- a migração segue e a busca continua como era, só sem o índice.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_trgm indisponível (%): a busca por texto fica sem índice', SQLERRM;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS "Produto_nome_busca_idx" ON "Produto" USING gin ((translate(lower(coalesce("nome", '''')), ''áàâãäåéèêëíìîïóòôõöúùûüçñý'', ''aaaaaaeeeeiiiiooooouuuucny'')) gin_trgm_ops)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS "Produto_codigo_busca_idx" ON "Produto" USING gin ((translate(lower(coalesce("codigo", '''')), ''áàâãäåéèêëíìîïóòôõöúùûüçñý'', ''aaaaaaeeeeiiiiooooouuuucny'')) gin_trgm_ops)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS "Produto_gtin_busca_idx" ON "Produto" USING gin ((translate(lower(coalesce("gtin", '''')), ''áàâãäåéèêëíìîïóòôõöúùûüçñý'', ''aaaaaaeeeeiiiiooooouuuucny'')) gin_trgm_ops)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS "Pessoa_nome_busca_idx" ON "Pessoa" USING gin ((translate(lower(coalesce("nome", '''')), ''áàâãäåéèêëíìîïóòôõöúùûüçñý'', ''aaaaaaeeeeiiiiooooouuuucny'')) gin_trgm_ops)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS "Pessoa_fantasia_busca_idx" ON "Pessoa" USING gin ((translate(lower(coalesce("fantasia", '''')), ''áàâãäåéèêëíìîïóòôõöúùûüçñý'', ''aaaaaaeeeeiiiiooooouuuucny'')) gin_trgm_ops)';
    -- Busca das listas (vendas, OS, orçamentos, compras, financeiro), que compara o texto como está (ILIKE): cliente
    -- ou fornecedor pelo nome, fantasia e CPF/CNPJ (src/lib/busca/pessoas.ts), produto vendido pelo nome e a
    -- descrição dos itens avulsos (só eles têm descrição).
    EXECUTE 'CREATE INDEX IF NOT EXISTS "Pessoa_nome_texto_idx" ON "Pessoa" USING gin ("nome" gin_trgm_ops)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS "Pessoa_fantasia_texto_idx" ON "Pessoa" USING gin ("fantasia" gin_trgm_ops)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS "Pessoa_documento_texto_idx" ON "Pessoa" USING gin ("documento" gin_trgm_ops)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS "Produto_nome_texto_idx" ON "Produto" USING gin ("nome" gin_trgm_ops)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS "VendaItem_descricao_texto_idx" ON "VendaItem" USING gin ("descricao" gin_trgm_ops) WHERE "descricao" IS NOT NULL';
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'índices de busca por texto não criados (%)', SQLERRM;
END $$;

-- estatísticas das expressões novas (sem isto o banco só aprende a usar os índices no próximo autovacuum)
ANALYZE "Produto";
ANALYZE "Pessoa";
ANALYZE "OrdemServico";

-- JIT desligado neste banco. O JIT do PostgreSQL "compila" a consulta antes de rodar quando acha que ela é cara; só
-- compensa em consulta de muitos segundos. Aqui as consultas são curtas e a compilação custava mais que a consulta:
-- medido com 10x o volume, cada lista de vendas perdia ~15 ms e a busca por texto passava de 700 ms (com ele
-- desligado, ~50 ms); os relatórios grandes não mudaram. Vale para as conexões novas (o sistema reinicia ao
-- atualizar). Sem permissão para alterar o banco, a migração segue e fica como estava.
DO $$
BEGIN
  EXECUTE format('ALTER DATABASE %I SET jit = off', current_database());
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'jit não desligado (%)', SQLERRM;
END $$;
