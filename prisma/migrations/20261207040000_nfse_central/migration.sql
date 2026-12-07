-- NFS-e das mensalidades da Central de revenda (origemId = id da fatura na Central)
ALTER TYPE "OrigemDocumento" ADD VALUE IF NOT EXISTS 'CENTRAL';
