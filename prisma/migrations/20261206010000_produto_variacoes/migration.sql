-- Variações de produto (cor, tamanho…) como produtos filhos com estoque próprio
ALTER TABLE "Produto" ADD COLUMN "gradeIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Produto" ADD COLUMN "paiId" TEXT;
ALTER TABLE "Produto" ADD COLUMN "atributos" JSONB;
ALTER TABLE "Produto" ADD COLUMN "variacaoNome" TEXT;
ALTER TABLE "Produto" ADD COLUMN "precoProprio" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "Produto_paiId_idx" ON "Produto"("paiId");
ALTER TABLE "Produto" ADD CONSTRAINT "Produto_paiId_fkey" FOREIGN KEY ("paiId") REFERENCES "Produto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
