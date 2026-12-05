-- CreateIndex
CREATE INDEX "OsItemProduto_osId_idx" ON "OsItemProduto"("osId");

-- CreateIndex
CREATE INDEX "OsItemProduto_produtoId_idx" ON "OsItemProduto"("produtoId");

-- CreateIndex
CREATE INDEX "OsItemServico_osId_idx" ON "OsItemServico"("osId");

-- CreateIndex
CREATE INDEX "OsHistorico_osId_idx" ON "OsHistorico"("osId");

-- CreateIndex
CREATE INDEX "Venda_clienteId_idx" ON "Venda"("clienteId");

-- CreateIndex
CREATE INDEX "VendaParcela_vendaId_idx" ON "VendaParcela"("vendaId");

-- CreateIndex
CREATE INDEX "VendaHistorico_vendaId_idx" ON "VendaHistorico"("vendaId");

-- CreateIndex
CREATE INDEX "Devolucao_vendaId_idx" ON "Devolucao"("vendaId");

-- CreateIndex
CREATE INDEX "DevolucaoItem_devolucaoId_idx" ON "DevolucaoItem"("devolucaoId");

-- CreateIndex
CREATE INDEX "VendaItem_vendaId_idx" ON "VendaItem"("vendaId");

-- CreateIndex
CREATE INDEX "VendaItem_produtoId_idx" ON "VendaItem"("produtoId");

-- CreateIndex
CREATE INDEX "VendaItemServico_vendaId_idx" ON "VendaItemServico"("vendaId");

-- CreateIndex
CREATE INDEX "VendaPagamento_vendaId_idx" ON "VendaPagamento"("vendaId");

-- CreateIndex
CREATE INDEX "Compra_fornecedorId_idx" ON "Compra"("fornecedorId");

-- CreateIndex
CREATE INDEX "CompraItem_compraId_idx" ON "CompraItem"("compraId");

-- CreateIndex
CREATE INDEX "CompraItem_produtoId_idx" ON "CompraItem"("produtoId");

-- CreateIndex
CREATE INDEX "CompraItemServico_compraId_idx" ON "CompraItemServico"("compraId");

-- CreateIndex
CREATE INDEX "CompraHistorico_compraId_idx" ON "CompraHistorico"("compraId");

-- CreateIndex
CREATE INDEX "AjusteEstoqueItem_ajusteId_idx" ON "AjusteEstoqueItem"("ajusteId");

-- CreateIndex
CREATE INDEX "TransferenciaEstoqueItem_transferenciaId_idx" ON "TransferenciaEstoqueItem"("transferenciaId");

-- CreateIndex
CREATE INDEX "CotacaoItem_cotacaoId_idx" ON "CotacaoItem"("cotacaoId");

-- CreateIndex
CREATE INDEX "Lancamento_pessoaId_idx" ON "Lancamento"("pessoaId");

-- CreateIndex
CREATE INDEX "Lancamento_transacaoId_idx" ON "Lancamento"("transacaoId");

-- CreateIndex
CREATE INDEX "NotaEvento_notaId_idx" ON "NotaEvento"("notaId");

-- CreateIndex
CREATE INDEX "OrcamentoItem_orcamentoId_idx" ON "OrcamentoItem"("orcamentoId");

-- CreateIndex
CREATE INDEX "OrcamentoServico_orcamentoId_idx" ON "OrcamentoServico"("orcamentoId");

-- CreateIndex
CREATE INDEX "OrcamentoParcela_orcamentoId_idx" ON "OrcamentoParcela"("orcamentoId");

-- CreateIndex
CREATE INDEX "OrcamentoHistorico_orcamentoId_idx" ON "OrcamentoHistorico"("orcamentoId");

-- CreateIndex
CREATE INDEX "Contrato_clienteId_idx" ON "Contrato"("clienteId");

-- CreateIndex
CREATE INDEX "ContratoServico_contratoId_idx" ON "ContratoServico"("contratoId");

-- CreateIndex
CREATE INDEX "ContratoHistorico_contratoId_idx" ON "ContratoHistorico"("contratoId");

-- CreateIndex
CREATE INDEX "AvisoBoleto_lancamentoId_idx" ON "AvisoBoleto"("lancamentoId");

-- CreateIndex
CREATE INDEX "Chamado_osId_idx" ON "Chamado"("osId");

