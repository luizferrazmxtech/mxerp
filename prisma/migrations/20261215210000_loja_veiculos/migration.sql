-- Personalização por segmento da empresa (loja de veículos) e cadastro de veículos ligado ao produto
ALTER TABLE "Empresa" ADD COLUMN "segmento" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Produto" ADD COLUMN "reducaoBcIcms" DECIMAL(7,4);

CREATE TABLE "Veiculo" (
    "id" TEXT NOT NULL,
    "produtoId" TEXT NOT NULL,
    "condicao" TEXT NOT NULL DEFAULT 'USADO',
    "tipo" TEXT NOT NULL DEFAULT 'AUTOMOVEL',
    "marca" TEXT,
    "modelo" TEXT,
    "versao" TEXT,
    "anoFabricacao" INTEGER,
    "anoModelo" INTEGER,
    "placa" TEXT,
    "chassi" TEXT,
    "renavam" TEXT,
    "cor" TEXT,
    "corDenatran" TEXT,
    "combustivel" TEXT,
    "km" INTEGER,
    "cambio" TEXT,
    "portas" INTEGER,
    "numeroMotor" TEXT,
    "potencia" TEXT,
    "cilindradas" TEXT,
    "lotacao" INTEGER,
    "opcionais" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "observacoes" TEXT,
    "codigoFipe" TEXT,
    "valorFipe" DECIMAL(14,2),
    "dataEntrada" TIMESTAMP(3),
    "tpOp" TEXT NOT NULL DEFAULT '0',
    "codigoCor" TEXT,
    "tpPint" TEXT,
    "tpVeic" TEXT,
    "espVeic" TEXT,
    "condVin" TEXT NOT NULL DEFAULT 'N',
    "condVeic" TEXT NOT NULL DEFAULT '1',
    "cMod" TEXT,
    "cmt" DECIMAL(10,4),
    "distEixos" TEXT,
    "numeroSerie" TEXT,
    "tpRest" TEXT NOT NULL DEFAULT '0',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Veiculo_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Veiculo_produtoId_key" ON "Veiculo"("produtoId");
CREATE INDEX "Veiculo_placa_idx" ON "Veiculo"("placa");
CREATE INDEX "Veiculo_chassi_idx" ON "Veiculo"("chassi");
ALTER TABLE "Veiculo" ADD CONSTRAINT "Veiculo_produtoId_fkey" FOREIGN KEY ("produtoId") REFERENCES "Produto"("id") ON DELETE CASCADE ON UPDATE CASCADE;
