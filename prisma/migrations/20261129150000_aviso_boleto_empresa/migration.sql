-- Aviso de boleto pago sem conta: integração/empresa onde foi pago e vencimento do boleto
ALTER TABLE "AvisoBoleto" ADD COLUMN "interId" TEXT;
ALTER TABLE "AvisoBoleto" ADD COLUMN "empresaId" TEXT;
ALTER TABLE "AvisoBoleto" ADD COLUMN "vencimento" DATE;
CREATE INDEX "AvisoBoleto_empresaId_idx" ON "AvisoBoleto"("empresaId");

-- os que vieram de um boleto do MXERP: a integração do boleto
UPDATE "AvisoBoleto" a SET "interId" = COALESCE(b."interId", 'inter')
  FROM "Boleto" b WHERE a."boletoId" = b."id" AND a."interId" IS NULL;
-- empresa: a dona da integração; senão a da conta envolvida
UPDATE "AvisoBoleto" a SET "empresaId" = i."empresaId"
  FROM "IntegracaoInter" i WHERE a."interId" = i."id" AND a."empresaId" IS NULL AND i."empresaId" IS NOT NULL;
-- senão, a empresa da conta envolvida
UPDATE "AvisoBoleto" a SET "empresaId" = l."empresaId"
  FROM "Lancamento" l WHERE a."lancamentoId" = l."id" AND a."empresaId" IS NULL AND l."empresaId" IS NOT NULL;
-- boleto de fora sem nada disso: a conta bancária onde caiu a linha do extrato com o mesmo nosso número
UPDATE "AvisoBoleto" a SET "interId" = COALESCE(a."interId", i."id"),
  "empresaId" = CASE WHEN c."empresaId" = '' THEN (SELECT e."id" FROM "Empresa" e ORDER BY e."createdAt" ASC LIMIT 1) ELSE c."empresaId" END
  FROM "TransacaoBancaria" t
  JOIN "ContaBancaria" c ON c."id" = t."contaBancariaId"
  LEFT JOIN "IntegracaoInter" i ON i."contaBancariaId" = c."id"
  WHERE a."empresaId" IS NULL AND a."nossoNumero" IS NOT NULL AND t."documento" = a."nossoNumero" AND t."valor" > 0;
