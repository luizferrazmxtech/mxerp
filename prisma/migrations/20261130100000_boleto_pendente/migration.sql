-- Boleto solto da parcela enquanto o Inter processava: guarda a parcela para ele voltar se o Inter registrar
ALTER TABLE "Boleto" ADD COLUMN "lancamentoPendenteId" TEXT;
CREATE INDEX "Boleto_lancamentoPendenteId_idx" ON "Boleto"("lancamentoPendenteId");

-- os já soltos (cancelados pelo usuário ou trocados por estarem travados): a parcela é a do boleto emitido
-- depois, no mesmo Inter, com o mesmo valor e vencimento
UPDATE "Boleto" o SET "lancamentoPendenteId" = (
  SELECT b."lancamentoId" FROM "Boleto" b
   WHERE b."lancamentoId" IS NOT NULL AND b."valor" = o."valor" AND b."vencimento" = o."vencimento"
     AND COALESCE(b."interId", 'inter') = COALESCE(o."interId", 'inter') AND b."createdAt" > o."createdAt"
   ORDER BY b."createdAt" LIMIT 1)
 WHERE o."lancamentoId" IS NULL
   AND o."situacao" IN ('EMITINDO', 'EM_PROCESSAMENTO', 'A_RECEBER', 'ATRASADO', 'PROTESTO')
   AND (o."erro" LIKE 'Substituído%' OR o."erro" LIKE '%Cancelado pelo usuário no ERP%');
