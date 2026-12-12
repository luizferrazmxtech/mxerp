-- AlterTable
ALTER TABLE "AnuncioMarketplace" ADD COLUMN     "analisadoEm" TIMESTAMP(3),
ADD COLUMN     "catalogo" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "catalogoStatus" TEXT,
ADD COLUMN     "categoriaId" TEXT,
ADD COLUMN     "desempenho" TEXT,
ADD COLUMN     "erro" TEXT,
ADD COLUMN     "estoqueCanal" INTEGER,
ADD COLUMN     "estoqueEnviado" INTEGER,
ADD COLUMN     "freteGratis" BOOLEAN,
ADD COLUMN     "freteVendedor" DECIMAL(14,2),
ADD COLUMN     "imagem" TEXT,
ADD COLUMN     "logistica" TEXT,
ADD COLUMN     "motivo" TEXT,
ADD COLUMN     "permalink" TEXT,
ADD COLUMN     "preco" DECIMAL(14,2),
ADD COLUMN     "precoParaGanhar" DECIMAL(14,2),
ADD COLUMN     "precoVencedor" DECIMAL(14,2),
ADD COLUMN     "publicadoPeloErp" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "saude" DECIMAL(5,4),
ADD COLUMN     "status" TEXT,
ADD COLUMN     "tarifaVenda" DECIMAL(14,2),
ADD COLUMN     "tipoAnuncio" TEXT,
ADD COLUMN     "vendas30" INTEGER,
ADD COLUMN     "vendas7" INTEGER,
ADD COLUMN     "vendasAnt7" INTEGER,
ADD COLUMN     "vendidosTotal" INTEGER,
ADD COLUMN     "visitas30" INTEGER,
ADD COLUMN     "visitas7" INTEGER,
ADD COLUMN     "visitasAnt7" INTEGER;

-- AlterTable
ALTER TABLE "IntegracaoMarketplace" ADD COLUMN     "embalagemCusto" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "impostoPct" DECIMAL(7,4),
ADD COLUMN     "margemMinimaPct" DECIMAL(7,4) NOT NULL DEFAULT 10,
ADD COLUMN     "outrosCustosPct" DECIMAL(7,4) NOT NULL DEFAULT 0,
ADD COLUMN     "sincronizarEstoque" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "tipoAnuncioPadrao" TEXT NOT NULL DEFAULT 'gold_special',
ADD COLUMN     "ultimaAnaliseEm" TIMESTAMP(3),
ADD COLUMN     "ultimaAnaliseMsg" TEXT;

-- CreateTable
CREATE TABLE "AnuncioMetrica" (
    "id" TEXT NOT NULL,
    "anuncioRefId" TEXT NOT NULL,
    "dia" DATE NOT NULL,
    "visitas" INTEGER NOT NULL DEFAULT 0,
    "vendas" INTEGER NOT NULL DEFAULT 0,
    "preco" DECIMAL(14,2),
    "catalogoStatus" TEXT,

    CONSTRAINT "AnuncioMetrica_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AnuncioMetrica_anuncioRefId_dia_key" ON "AnuncioMetrica"("anuncioRefId", "dia");

-- CreateIndex
CREATE INDEX "AnuncioMarketplace_produtoId_idx" ON "AnuncioMarketplace"("produtoId");

-- AddForeignKey
ALTER TABLE "AnuncioMetrica" ADD CONSTRAINT "AnuncioMetrica_anuncioRefId_fkey" FOREIGN KEY ("anuncioRefId") REFERENCES "AnuncioMarketplace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

