-- Shopee: integração no mesmo modelo dos marketplaces (id SHOPEE)
ALTER TABLE "IntegracaoMarketplace" ADD COLUMN "apiHost" TEXT;
ALTER TABLE "IntegracaoMarketplace" ADD COLUMN "diasLiberacao" INTEGER NOT NULL DEFAULT 10;
ALTER TABLE "IntegracaoMarketplace" ADD COLUMN "faixasTarifa" JSONB;
ALTER TABLE "IntegracaoMarketplace" ADD COLUMN "tarifaExtraItem" DECIMAL(14,2) NOT NULL DEFAULT 0;
ALTER TABLE "AnuncioMarketplace" ADD COLUMN "visitasTotal" INTEGER;
ALTER TABLE "PerguntaMarketplace" ADD COLUMN "nota" INTEGER;
ALTER TABLE "PerguntaMarketplace" ADD COLUMN "pedidoExterno" TEXT;
