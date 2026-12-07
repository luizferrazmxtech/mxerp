-- NFS-e da mensalidade (emitida pelo MXERP da MXTECH numa série própria)
ALTER TABLE "Fatura" ADD COLUMN "nfseSituacao" TEXT;
ALTER TABLE "Fatura" ADD COLUMN "nfseNumero" INTEGER;
ALTER TABLE "Fatura" ADD COLUMN "nfseMsg" TEXT;
ALTER TABLE "Fatura" ADD COLUMN "nfseTentadaEm" TIMESTAMP(3);
ALTER TABLE "Fatura" ADD COLUMN "nfseEmailEm" TIMESTAMP(3);
