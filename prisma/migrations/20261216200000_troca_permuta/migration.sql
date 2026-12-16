-- Forma de pagamento "Troca / Permuta": a conta a receber gera uma conta a pagar ao cliente pelo bem recebido e as
-- duas são compensadas uma com a outra, sem passar por caixa nem banco.
ALTER TABLE "FormaPagamento" ADD COLUMN "permuta" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "categoriaPermutaId" TEXT;

ALTER TABLE "Lancamento" ADD COLUMN "compensado" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "permutaDeId" TEXT;

CREATE INDEX "Lancamento_permutaDeId_idx" ON "Lancamento"("permutaDeId");

ALTER TABLE "Lancamento" ADD CONSTRAINT "Lancamento_permutaDeId_fkey" FOREIGN KEY ("permutaDeId") REFERENCES "Lancamento"("id") ON DELETE CASCADE ON UPDATE CASCADE;
