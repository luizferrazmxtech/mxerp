-- Empresa pode ou não fazer venda balcão (PDV/caixas) e vender produtos
ALTER TABLE "Empresa" ADD COLUMN "vendaBalcao" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Empresa" ADD COLUMN "vendeProdutos" BOOLEAN NOT NULL DEFAULT true;

-- VFX INFO SERVICE (antes MXTECH SERVICE) só presta serviços: sem venda balcão e sem produtos
UPDATE "Empresa" SET "vendaBalcao" = false, "vendeProdutos" = false WHERE "cnpj" = '36130603000155';
