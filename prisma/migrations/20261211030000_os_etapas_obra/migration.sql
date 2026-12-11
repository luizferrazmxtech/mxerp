-- Obra da OS (agrupa OS para faturar juntas) e faturamento por etapas
ALTER TABLE "OrdemServico" ADD COLUMN "obra" TEXT;
CREATE INDEX "OrdemServico_obra_idx" ON "OrdemServico"("obra");

ALTER TABLE "OsItemProduto" ADD COLUMN "etapa" INTEGER;
ALTER TABLE "OsItemServico" ADD COLUMN "etapa" INTEGER;
ALTER TABLE "Lancamento" ADD COLUMN "osEtapa" INTEGER;
ALTER TABLE "LancamentoAgrupado" ADD COLUMN "osEtapa" INTEGER;
ALTER TABLE "NotaFiscal" ADD COLUMN "osEtapa" INTEGER;

CREATE TABLE "OsEtapa" (
    "id" TEXT NOT NULL,
    "osId" TEXT NOT NULL,
    "numero" INTEGER NOT NULL,
    "nome" TEXT,
    "empresaServicosId" TEXT,
    "totalProdutos" DECIMAL(14,2) NOT NULL,
    "totalServicos" DECIMAL(14,2) NOT NULL,
    "desconto" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(14,2) NOT NULL,
    "faturadaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "usuarioNome" TEXT,
    CONSTRAINT "OsEtapa_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OsEtapa_osId_numero_key" ON "OsEtapa"("osId", "numero");
ALTER TABLE "OsEtapa" ADD CONSTRAINT "OsEtapa_osId_fkey" FOREIGN KEY ("osId") REFERENCES "OrdemServico"("id") ON DELETE CASCADE ON UPDATE CASCADE;
