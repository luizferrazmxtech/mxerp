-- DropForeignKey
ALTER TABLE "FornecedorCarteira" DROP CONSTRAINT "FornecedorCarteira_fornecedorId_fkey";

-- AlterTable
ALTER TABLE "CarteiraFechamento" DROP COLUMN "mes",
ADD COLUMN     "data" DATE NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "FormaPagamento" ADD COLUMN     "carteiraFornecedor" BOOLEAN NOT NULL DEFAULT false;

-- DropTable
DROP TABLE "FornecedorCarteira";

