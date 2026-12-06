-- Aba Conciliados da conciliação bancária: mostra uma página do extrato, do mais novo para o mais antigo. Sem um
-- índice pela data o banco lia e ordenava o extrato inteiro para devolver 50 linhas.
CREATE INDEX "TransacaoBancaria_data_idx" ON "TransacaoBancaria"("data");
