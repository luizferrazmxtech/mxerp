-- CreateTable
CREATE TABLE "OsDeslocamento" (
    "id" TEXT NOT NULL,
    "osId" TEXT NOT NULL,
    "inicio" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fim" TIMESTAMP(3),
    "iniciadoPor" TEXT NOT NULL,
    "iniciadoPorId" TEXT,
    "encerradoPor" TEXT,
    "origemLat" DOUBLE PRECISION,
    "origemLng" DOUBLE PRECISION,
    "origemPrecisao" DOUBLE PRECISION,
    "destinoLat" DOUBLE PRECISION,
    "destinoLng" DOUBLE PRECISION,
    "destinoPrecisao" DOUBLE PRECISION,
    "distanciaKm" DOUBLE PRECISION,
    "motivo" TEXT,

    CONSTRAINT "OsDeslocamento_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OsDeslocamento_osId_idx" ON "OsDeslocamento"("osId");

-- AddForeignKey
ALTER TABLE "OsDeslocamento" ADD CONSTRAINT "OsDeslocamento_osId_fkey" FOREIGN KEY ("osId") REFERENCES "OrdemServico"("id") ON DELETE CASCADE ON UPDATE CASCADE;

