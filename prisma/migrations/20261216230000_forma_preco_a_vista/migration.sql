-- Preço à vista só para as formas marcadas (dinheiro, débito e Pix por padrão); as demais usam o preço parcelado
ALTER TABLE "FormaPagamento" ADD COLUMN "precoAVista" BOOLEAN NOT NULL DEFAULT false;
UPDATE "FormaPagamento" SET "precoAVista" = true WHERE "tPag" IN ('01', '04', '17', '20') AND NOT "permuta" AND NOT "carteiraFornecedor";
