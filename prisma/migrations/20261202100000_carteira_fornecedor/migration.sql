-- AlterEnum
ALTER TYPE "OrigemDocumento" ADD VALUE 'CARTEIRA';

-- AlterTable
ALTER TABLE "Compra" ADD COLUMN     "carteiraFechamentoId" TEXT,
ADD COLUMN     "carteiraValor" DECIMAL(14,2);

-- AlterTable
ALTER TABLE "ContaBancaria" ADD COLUMN     "fornecedorId" TEXT;

-- CreateTable
CREATE TABLE "FornecedorCarteira" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL DEFAULT '',
    "fornecedorId" TEXT NOT NULL,
    "parcelas" INTEGER NOT NULL DEFAULT 10,
    "diasPrimeira" INTEGER NOT NULL DEFAULT 30,
    "ativa" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FornecedorCarteira_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CarteiraFechamento" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT,
    "fornecedorId" TEXT NOT NULL,
    "mes" DATE NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,
    "parcelas" INTEGER NOT NULL,
    "usuarioNome" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CarteiraFechamento_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FornecedorCarteira_empresaId_fornecedorId_key" ON "FornecedorCarteira"("empresaId", "fornecedorId");

-- CreateIndex
CREATE INDEX "CarteiraFechamento_empresaId_idx" ON "CarteiraFechamento"("empresaId");

-- AddForeignKey
ALTER TABLE "Compra" ADD CONSTRAINT "Compra_carteiraFechamentoId_fkey" FOREIGN KEY ("carteiraFechamentoId") REFERENCES "CarteiraFechamento"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContaBancaria" ADD CONSTRAINT "ContaBancaria_fornecedorId_fkey" FOREIGN KEY ("fornecedorId") REFERENCES "Pessoa"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FornecedorCarteira" ADD CONSTRAINT "FornecedorCarteira_fornecedorId_fkey" FOREIGN KEY ("fornecedorId") REFERENCES "Pessoa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CarteiraFechamento" ADD CONSTRAINT "CarteiraFechamento_fornecedorId_fkey" FOREIGN KEY ("fornecedorId") REFERENCES "Pessoa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

