-- NFS-e só para os clientes marcados; empresa emissora gravada na nota
ALTER TABLE "Cliente" ADD COLUMN "emitirNota" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "NotaServico" ADD COLUMN "cnpjPrestador" TEXT;
