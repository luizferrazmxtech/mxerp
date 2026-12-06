-- Registros falsos de "Cadastrou…" na auditoria (erro corrigido em 05/12/2026).
-- O QUE SÃO: até a correção, cada abertura do Financeiro, da Conciliação e do PDV, e cada venda/OS salva, gravava
--   "Cadastrou forma de pagamento…", "Cadastrou plano de contas…" ou "Cadastrou conta bancária…" de cadastros que
--   já existiam (o sistema só conferia se o padrão estava criado). Nada foi cadastrado de verdade nessas vezes.
-- COMO SÃO ACHADOS: um cadastro só nasce uma vez. Para cada forma de pagamento, conta do plano e conta bancária,
--   o primeiro registro da história fica; todo "Cadastrou" que aparece DEPOIS de outro registro do mesmo cadastro
--   é falso. Alterações e exclusões nunca entram, nem os outros cadastros e documentos.
-- Este arquivo só monta a lista (não apaga nada). Quem conta ou apaga é ./vps/mxerp.sh auditoria-falsos.
CREATE TEMP VIEW cadastros_falsos AS
SELECT id, entidade, "entidadeId", "createdAt", descricao
  FROM (
    SELECT r.id, r.entidade, r."entidadeId", r."createdAt", r.descricao, r.acao,
           ROW_NUMBER() OVER (PARTITION BY r.entidade, r."entidadeId" ORDER BY r."createdAt", r.id) AS ordem
      FROM "RegistroAuditoria" r
     WHERE r.entidade IN ('FormaPagamento', 'CategoriaFinanceira', 'ContaBancaria')
       AND r."entidadeId" IS NOT NULL
  ) x
 WHERE x.acao = 'CRIAR' AND x.ordem > 1;
