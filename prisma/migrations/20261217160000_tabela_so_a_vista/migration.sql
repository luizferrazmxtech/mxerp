-- Tabela de valor que só aceita as formas de pagamento com preço à vista (Pix, dinheiro, débito)
ALTER TABLE "TipoValor" ADD COLUMN "soAVista" BOOLEAN NOT NULL DEFAULT false;
