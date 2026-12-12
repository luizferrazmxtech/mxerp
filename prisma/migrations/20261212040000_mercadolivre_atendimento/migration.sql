-- AlterTable
ALTER TABLE "AnuncioMarketplace" ADD COLUMN     "adsAcos" DECIMAL(7,2),
ADD COLUMN     "adsCliques30" INTEGER,
ADD COLUMN     "adsCusto30" DECIMAL(14,2),
ADD COLUMN     "adsReceita30" DECIMAL(14,2),
ADD COLUMN     "adsUnidades30" INTEGER,
ADD COLUMN     "margemSugerida" DECIMAL(7,2),
ADD COLUMN     "precoSugerido" DECIMAL(14,2),
ADD COLUMN     "sugestaoMotivo" TEXT;

-- AlterTable
ALTER TABLE "IntegracaoMarketplace" ADD COLUMN     "adsAdvertiserId" TEXT,
ADD COLUMN     "avisoAtendimento" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "avisoDiario" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "avisoNumeros" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "reputacao" JSONB,
ADD COLUMN     "reputacaoEm" TIMESTAMP(3),
ADD COLUMN     "ultimoAlertaDia" TEXT,
ADD COLUMN     "ultimoAtendimentoEm" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PedidoMarketplace" ADD COLUMN     "mensagemAvisadaEm" TIMESTAMP(3),
ADD COLUMN     "mensagemEm" TIMESTAMP(3),
ADD COLUMN     "mensagensNaoLidas" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "PerguntaMarketplace" (
    "id" TEXT NOT NULL,
    "canal" TEXT NOT NULL,
    "externoId" TEXT NOT NULL,
    "anuncioId" TEXT NOT NULL,
    "texto" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "dataPergunta" TIMESTAMP(3) NOT NULL,
    "compradorId" TEXT,
    "resposta" TEXT,
    "respondidaEm" TIMESTAMP(3),
    "respondidaPor" TEXT,
    "avisadoEm" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PerguntaMarketplace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReclamacaoMarketplace" (
    "id" TEXT NOT NULL,
    "canal" TEXT NOT NULL,
    "externoId" TEXT NOT NULL,
    "pedidoExterno" TEXT,
    "tipo" TEXT NOT NULL,
    "etapa" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "motivo" TEXT,
    "resolucao" TEXT,
    "beneficiado" TEXT,
    "abertaEm" TIMESTAMP(3) NOT NULL,
    "atualizadaEm" TIMESTAMP(3) NOT NULL,
    "acao" TEXT NOT NULL DEFAULT 'PENDENTE',
    "acaoEm" TIMESTAMP(3),
    "acaoPor" TEXT,
    "acaoObs" TEXT,
    "avisadoEm" TIMESTAMP(3),
    "dados" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReclamacaoMarketplace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PromocaoMarketplace" (
    "id" TEXT NOT NULL,
    "canal" TEXT NOT NULL,
    "promocaoId" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "nome" TEXT,
    "inicio" TIMESTAMP(3),
    "fim" TIMESTAMP(3),
    "anuncioId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "precoOriginal" DECIMAL(14,2),
    "precoPromo" DECIMAL(14,2),
    "precoMin" DECIMAL(14,2),
    "precoMax" DECIMAL(14,2),
    "meliPct" DECIMAL(7,2),
    "margemPct" DECIMAL(7,2),
    "lucro" DECIMAL(14,2),
    "visto" BOOLEAN NOT NULL DEFAULT true,
    "erro" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PromocaoMarketplace_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PerguntaMarketplace_status_idx" ON "PerguntaMarketplace"("status");

-- CreateIndex
CREATE UNIQUE INDEX "PerguntaMarketplace_canal_externoId_key" ON "PerguntaMarketplace"("canal", "externoId");

-- CreateIndex
CREATE INDEX "ReclamacaoMarketplace_status_idx" ON "ReclamacaoMarketplace"("status");

-- CreateIndex
CREATE UNIQUE INDEX "ReclamacaoMarketplace_canal_externoId_key" ON "ReclamacaoMarketplace"("canal", "externoId");

-- CreateIndex
CREATE INDEX "PromocaoMarketplace_status_idx" ON "PromocaoMarketplace"("status");

-- CreateIndex
CREATE UNIQUE INDEX "PromocaoMarketplace_canal_promocaoId_anuncioId_key" ON "PromocaoMarketplace"("canal", "promocaoId", "anuncioId");

