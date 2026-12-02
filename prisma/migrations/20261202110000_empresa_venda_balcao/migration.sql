-- Empresa pode ou não fazer venda balcão (PDV/caixas)
ALTER TABLE "Empresa" ADD COLUMN "vendaBalcao" BOOLEAN NOT NULL DEFAULT true;

-- VFX INFO SERVICE (antes MXTECH SERVICE) só presta serviços: sem venda balcão
UPDATE "Empresa" SET "vendaBalcao" = false WHERE "cnpj" = '36130603000155';
