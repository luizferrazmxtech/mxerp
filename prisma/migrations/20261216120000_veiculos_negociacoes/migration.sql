-- Loja de veículos: financeiras (retornos, prazos e coeficientes), vistoria do usado na troca, negociações (propostas)
-- e uso da tabela de valor de venda (à vista x parcelado)
ALTER TABLE "TipoValor" ADD COLUMN "uso" TEXT NOT NULL DEFAULT '';

CREATE TABLE "Financeira" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT,
    "nome" TEXT NOT NULL,
    "cnpj" TEXT,
    "contato" TEXT,
    "telefone" TEXT,
    "email" TEXT,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "retornos" JSONB NOT NULL DEFAULT '[]',
    "prazos" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "coeficientes" JSONB NOT NULL DEFAULT '{}',
    "observacoes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Financeira_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Financeira_empresaId_idx" ON "Financeira"("empresaId");

CREATE TABLE "Vistoria" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT,
    "numero" INTEGER NOT NULL,
    "data" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "situacao" TEXT NOT NULL DEFAULT 'ABERTA',
    "clienteId" TEXT,
    "proprietario" TEXT,
    "telefone" TEXT,
    "avaliadorId" TEXT,
    "avaliadorNome" TEXT,
    "tipo" TEXT NOT NULL DEFAULT 'AUTOMOVEL',
    "marca" TEXT,
    "modelo" TEXT,
    "versao" TEXT,
    "anoFabricacao" INTEGER,
    "anoModelo" INTEGER,
    "placa" TEXT,
    "chassi" TEXT,
    "renavam" TEXT,
    "cor" TEXT,
    "combustivel" TEXT,
    "cambio" TEXT,
    "km" INTEGER,
    "itens" JSONB NOT NULL DEFAULT '[]',
    "codigoFipe" TEXT,
    "valorFipe" DECIMAL(14,2),
    "valorPretendido" DECIMAL(14,2),
    "custoReparos" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "valorAvaliado" DECIMAL(14,2),
    "observacoes" TEXT,
    "produtoId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Vistoria_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Vistoria_empresaId_numero_key" ON "Vistoria"("empresaId", "numero");
CREATE INDEX "Vistoria_empresaId_idx" ON "Vistoria"("empresaId");
CREATE INDEX "Vistoria_placa_idx" ON "Vistoria"("placa");
ALTER TABLE "Vistoria" ADD CONSTRAINT "Vistoria_clienteId_fkey" FOREIGN KEY ("clienteId") REFERENCES "Pessoa"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "Negociacao" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT,
    "numero" INTEGER NOT NULL,
    "data" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "situacao" TEXT NOT NULL DEFAULT 'ANALISE',
    "produtoId" TEXT NOT NULL,
    "clienteId" TEXT,
    "interessado" TEXT,
    "telefone" TEXT,
    "vendedorId" TEXT,
    "vendedorNome" TEXT,
    "tabela" TEXT NOT NULL DEFAULT 'AVISTA',
    "valorTabela" DECIMAL(14,2) NOT NULL,
    "valorProposta" DECIMAL(14,2) NOT NULL,
    "validade" DATE,
    "observacoes" TEXT,
    "analisadoPorId" TEXT,
    "analisadoPorNome" TEXT,
    "analisadoEm" TIMESTAMP(3),
    "parecer" TEXT,
    "valorContraproposta" DECIMAL(14,2),
    "vendaRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Negociacao_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Negociacao_empresaId_numero_key" ON "Negociacao"("empresaId", "numero");
CREATE INDEX "Negociacao_empresaId_idx" ON "Negociacao"("empresaId");
CREATE INDEX "Negociacao_produtoId_idx" ON "Negociacao"("produtoId");
ALTER TABLE "Negociacao" ADD CONSTRAINT "Negociacao_produtoId_fkey" FOREIGN KEY ("produtoId") REFERENCES "Produto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Negociacao" ADD CONSTRAINT "Negociacao_clienteId_fkey" FOREIGN KEY ("clienteId") REFERENCES "Pessoa"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "NegociacaoPagamento" (
    "id" TEXT NOT NULL,
    "negociacaoId" TEXT NOT NULL,
    "ordem" INTEGER NOT NULL DEFAULT 0,
    "tipo" TEXT NOT NULL,
    "valor" DECIMAL(14,2) NOT NULL,
    "vistoriaId" TEXT,
    "financeiraId" TEXT,
    "retorno" TEXT,
    "retornoPerc" DECIMAL(7,4),
    "prazo" INTEGER,
    "coeficiente" DECIMAL(12,8),
    "parcela" DECIMAL(14,2),
    "valorRetorno" DECIMAL(14,2),
    "vezes" INTEGER,
    "observacao" TEXT,
    CONSTRAINT "NegociacaoPagamento_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "NegociacaoPagamento_negociacaoId_idx" ON "NegociacaoPagamento"("negociacaoId");
ALTER TABLE "NegociacaoPagamento" ADD CONSTRAINT "NegociacaoPagamento_negociacaoId_fkey" FOREIGN KEY ("negociacaoId") REFERENCES "Negociacao"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "NegociacaoPagamento" ADD CONSTRAINT "NegociacaoPagamento_vistoriaId_fkey" FOREIGN KEY ("vistoriaId") REFERENCES "Vistoria"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "NegociacaoPagamento" ADD CONSTRAINT "NegociacaoPagamento_financeiraId_fkey" FOREIGN KEY ("financeiraId") REFERENCES "Financeira"("id") ON DELETE SET NULL ON UPDATE CASCADE;
