-- Motor dos marketplaces (TikTok Shop e os próximos): dados próprios de cada canal (ex.: shop_cipher, service_id do TikTok)
ALTER TABLE "IntegracaoMarketplace" ADD COLUMN "extras" JSONB;
