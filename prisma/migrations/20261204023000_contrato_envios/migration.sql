-- CreateTable
CREATE TABLE "ContratoEnvio" (
    "id" TEXT NOT NULL,
    "contratoId" TEXT NOT NULL,
    "cobrancaId" TEXT,
    "referencia" TEXT,
    "tipo" TEXT NOT NULL,
    "canal" TEXT,
    "para" TEXT,
    "ok" BOOLEAN NOT NULL,
    "mensagem" TEXT,
    "automatico" BOOLEAN NOT NULL DEFAULT true,
    "usuarioNome" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContratoEnvio_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ContratoEnvio_contratoId_createdAt_idx" ON "ContratoEnvio"("contratoId", "createdAt");

-- AddForeignKey
ALTER TABLE "ContratoEnvio" ADD CONSTRAINT "ContratoEnvio_contratoId_fkey" FOREIGN KEY ("contratoId") REFERENCES "Contrato"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- envios que já tinham saído (estavam só no histórico do contrato)
INSERT INTO "ContratoEnvio" ("id", "contratoId", "referencia", "tipo", "canal", "para", "ok", "automatico", "usuarioNome", "createdAt")
SELECT 'hist_' || h."id", h."contratoId",
  substring(h."descricao" from '([0-9]{2}/[0-9]{4}) enviado'),
  CASE WHEN h."descricao" LIKE 'Lembrete%' THEN 'LEMBRETE' ELSE 'BOLETO' END,
  CASE WHEN h."descricao" LIKE '%enviado para WhatsApp%' THEN 'WHATSAPP' ELSE 'EMAIL' END,
  substring(h."descricao" from 'enviado para (.*)$'),
  true, h."usuarioNome" IS NULL, h."usuarioNome", h."createdAt"
FROM "ContratoHistorico" h
WHERE h."descricao" ~ '^(Cobrança|Lembrete de pagamento) .* enviado para ';
