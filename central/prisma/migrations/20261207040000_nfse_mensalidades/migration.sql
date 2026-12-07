-- NFS-e das mensalidades da Central (série própria, separada da do MXERP)
-- CreateEnum
CREATE TYPE "SituacaoNota" AS ENUM ('RASCUNHO', 'ASSINADA', 'AUTORIZADA', 'REJEITADA', 'CANCELADA');

-- AlterTable
ALTER TABLE "Cliente" ADD COLUMN     "codigoMunicipio" TEXT;

-- AlterTable
ALTER TABLE "Fatura" ADD COLUMN     "nfseMsg" TEXT,
ADD COLUMN     "nfseTentadaEm" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "NotaServico" (
    "id" TEXT NOT NULL,
    "faturaId" TEXT NOT NULL,
    "ambiente" INTEGER NOT NULL,
    "serie" INTEGER NOT NULL,
    "numero" INTEGER NOT NULL,
    "situacao" "SituacaoNota" NOT NULL DEFAULT 'RASCUNHO',
    "chave" TEXT,
    "numeroNfse" INTEGER,
    "valor" DECIMAL(12,2) NOT NULL,
    "xml" TEXT,
    "motivo" TEXT,
    "emitidaEm" TIMESTAMP(3),
    "emailEm" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotaServico_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "NotaServico_chave_key" ON "NotaServico"("chave");

-- CreateIndex
CREATE INDEX "NotaServico_faturaId_idx" ON "NotaServico"("faturaId");

-- CreateIndex
CREATE UNIQUE INDEX "NotaServico_ambiente_serie_numero_key" ON "NotaServico"("ambiente", "serie", "numero");

-- AddForeignKey
ALTER TABLE "NotaServico" ADD CONSTRAINT "NotaServico_faturaId_fkey" FOREIGN KEY ("faturaId") REFERENCES "Fatura"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

