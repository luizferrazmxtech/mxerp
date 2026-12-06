-- Banco de TESTE com volume, para medir desempenho antes de mexer em tela/consulta (docs/desempenho.md).
-- NUNCA rode num banco de verdade: ele enche as tabelas de dados inventados.
--
--   createdb mxerp_perf && DATABASE_URL=postgresql://.../mxerp_perf npx prisma migrate deploy
--   psql -v escala=10 -f scripts/volume-teste.sql postgresql://.../mxerp_perf
--
-- escala=1 é mais ou menos a MXTECH de dez/2026 (3,2 mil vendas, 930 OS, 5,2 mil contas, 1,5 mil clientes,
-- 2,7 mil produtos); escala=10 são vários anos de uso ou um cliente grande da revenda.
-- Os dados ficam espalhados em 36 meses, com situações e baixas variadas (dado irreal engana a medição).
-- Entrar sem senha: cookie mxerp_sessao=perf-token (sessão criada abaixo para o administrador).
\set ON_ERROR_STOP on
\if :{?escala} \else \set escala 10 \endif
select setseed(0.42);
do $$ begin
  if current_database() !~ '(perf|teste|test)' then raise exception 'Só em banco de teste (nome com perf/teste): %', current_database(); end if;
  if exists (select 1 from "Venda") then raise exception 'O banco já tem vendas: rode num banco vazio (só com as migrações).'; end if;
end $$;

-- empresas (a principal primeiro) e usuários
insert into "Empresa"(id,"razaoSocial","nomeFantasia",cnpj,"createdAt","updatedAt") values
 ('emp1','LOJA PRINCIPAL DE TESTE LTDA','PRINCIPAL','11111111000191',now()-interval '4 years',now()),
 ('emp2','SERVICOS DE TESTE LTDA','SERVICOS','22222222000191',now()-interval '1 year',now());
update "Empresa" set "vendeProdutos"=false,"vendaBalcao"=false where id='emp2';
insert into "Usuario"(id,nome,email,papel,tecnico,vendedor) values
 ('u_admin','Administrador Teste','admin@teste.local','ADMIN',false,true),
 ('u_tec1','Técnico Um','tec1@teste.local','TECNICO',true,false),
 ('u_tec2','Técnico Dois','tec2@teste.local','TECNICO',true,false),
 ('u_tec3','Técnico Três','tec3@teste.local','TECNICO',true,false),
 ('u_vend1','Vendedor Um','vend1@teste.local','OPERADOR',false,true),
 ('u_vend2','Vendedora Dois','vend2@teste.local','OPERADOR',false,true);
insert into "Sessao"(id,"tokenHash","usuarioId",expira) values ('s_perf',encode(sha256('perf-token'),'hex'),'u_admin',now()+interval '10 years');
-- sessões antigas vencidas (ninguém saiu: só fecharam o navegador)
insert into "Sessao"(id,"tokenHash","usuarioId",expira)
select 's_v'||n, encode(sha256(('velha'||n)::bytea),'hex'), (array['u_admin','u_tec1','u_tec2','u_vend1'])[1+n%4], now()-(n||' hours')::interval
from generate_series(1, 300*:escala) n;

-- estrutura da principal (empresaId '')
insert into "FormaPagamento"(id,nome,"tPag") values ('fp1','Dinheiro','01'),('fp2','Pix','17'),('fp3','Cartão de crédito','03'),('fp4','Cartão de débito','04'),('fp5','Boleto','15'),('fp6','A prazo','99');
insert into "ContaBancaria"(id,nome,banco) values ('cb1','Banco Inter','077'),('cb2','Caixa da loja',null);
insert into "CategoriaFinanceira"(id,nome,tipo,"grupoDre",codigo)
select 'cat_r'||n, 'Receita '||n, 'RECEBER'::"TipoLancamento", 'RECEITA_BRUTA'::"GrupoDre", '1.'||n from generate_series(1,8) n
union all select 'cat_p'||n, 'Despesa '||n, 'PAGAR'::"TipoLancamento", (array['DESPESA_OPERACIONAL','CUSTO','DESPESA_FINANCEIRA','DEDUCOES'])[1+n%4]::"GrupoDre", '2.'||n from generate_series(1,30) n;
insert into "CentroCusto"(id,nome) select 'cc'||n,'Centro '||n from generate_series(1,6) n;
insert into "Deposito"(id,"empresaId",nome) values ('dep1','emp1','Loja'),('dep2','emp1','Carro 01');
insert into "Local"(id,"depositoId",corredor,prateleira,codigo) select 'loc'||n, case when n<=38 then 'dep1' else 'dep2' end, chr(65+n%6), lpad((n%12)::text,2,'0'), 'L-'||n from generate_series(1,40) n;

-- clientes e fornecedores
create temp table _nomes as select * from (values
 (array['JOAO','MARIA','JOSE','ANA','CARLOS','PAULO','LUCAS','MARCOS','FERNANDA','PATRICIA','RAFAEL','BRUNO','ALINE','CAMILA','EDUARDO','GABRIEL','JULIANA','LARISSA','RODRIGO','VANESSA','CONDOMINIO','MERCADO','PADARIA','OFICINA','CLINICA','ESCOLA','FARMACIA','TRANSPORTES','CONSTRUTORA','AUTO PECAS'],
  array['SILVA','SANTOS','OLIVEIRA','SOUZA','PEREIRA','COSTA','RODRIGUES','ALMEIDA','NASCIMENTO','LIMA','ARAUJO','FERNANDES','CARVALHO','GOMES','MARTINS','ROCHA','RIBEIRO','ALVES','MONTEIRO','MENDES','BARROS','FREITAS','BARBOSA','PINTO','MOURA','CAVALCANTI','DIAS','CASTRO','CAMPOS','CARDOSO'],
  array['CABO','SWITCH','ROTEADOR','CAMERA','FONTE','CONECTOR','INTERRUPTOR','TOMADA','SENSOR','CENTRAL','BATERIA','MODULO','ANTENA','RACK','PATCH CORD','HD','SSD','MEMORIA','MOUSE','TECLADO','MONITOR','NOBREAK','LAMPADA','DISJUNTOR','FECHADURA','CONTROLE','SUPORTE','ADAPTADOR','CARREGADOR','FILTRO'],
  array['GIGABIT','POE','WI-FI','IP','HDMI','USB-C','BRANCO','PRETO','12V','24V','BIVOLT','8 PORTAS','16 PORTAS','24 PORTAS','CAT6','CAT5E','FULL HD','4K','INTELBRAS','TP-LINK','UBIQUITI','HIKVISION','MULTILASER','1TB','480GB','8GB','SMART','EXTERNO','INTERNO','BLINDADO'])
) t(prim, sobr, prod, compl);

insert into "Pessoa"(id,"codigoCliente","codigoFornecedor","tipoPessoa",nome,fantasia,documento,email,telefone,celular,logradouro,numero,bairro,cidade,uf,cep,cliente,fornecedor,ativo,"createdAt","updatedAt")
select 'pes'||n, n, case when n%12=0 then n end, case when n%3=0 then 'FISICA' else 'JURIDICA' end::"TipoPessoa",
  prim[1+(n*7)%30]||' '||sobr[1+(n*13)%30]||' '||sobr[1+(n*17+3)%30]||case when n%3=0 then '' else ' LTDA' end,
  case when n%3<>0 then prim[1+(n*7)%30]||' '||sobr[1+(n*13)%30] end,
  lpad(n::text, case when n%3=0 then 11 else 14 end, '0'),
  'cliente'||n||'@teste.local', '11'||lpad((n*37%100000000)::text,8,'3'), '119'||lpad((n*53%100000000)::text,8,'8'),
  'RUA '||sobr[1+(n*5)%30], (n%2000)::text, 'CENTRO', (array['SAO PAULO','CAMPINAS','SANTOS','SOROCABA','JUNDIAI'])[1+n%5], 'SP', lpad((n*11%99999999)::text,8,'0'),
  n%12<>0 or n%24=0, n%12=0, n%25<>0, now()-((n*9973)%1095||' days')::interval, now()
from generate_series(1, 1500*:escala) n, _nomes;
update "Pessoa" set foto=decode(repeat('ffd8ffe000104a46494600010101006000600000',2000),'hex'), "fotoTipo"='image/jpeg' where id in (select 'pes'||n from generate_series(1,40*:escala) n);
insert into "PessoaContato"(id,"pessoaId",tipo,nome,contato) select 'pc'||n,'pes'||n,'E-mail','Financeiro','fin'||n||'@teste.local' from generate_series(1, 1500*:escala, 3) n;

-- produtos (10% inativos), preço na tabela padrão, saldo num local
insert into "Produto"(id,codigo,gtin,nome,"precoVenda",custo,ncm,"estoqueMinimo",ativo,"localPadraoId","createdAt","updatedAt")
select 'prd'||n, 'P'||lpad(n::text,6,'0'), '789'||lpad(n::text,10,'0'),
  (array['INF','ELE','AUT','CEL','SEG'])[1+n%5]||' - '||prod[1+(n*7)%30]||' '||compl[1+(n*11)%30]||' '||compl[1+(n*17+5)%30]||' '||(n%900),
  round((10+(n*37)%2000)::numeric,2), round((5+(n*37)%2000)*0.6,4), lpad((85000000+n%9000)::text,8,'0'), case when n%7=0 then 2 else 0 end, n%10<>0,
  'loc'||(1+n%38), now()-((n*7919)%1095||' days')::interval, now()
from generate_series(1, 2700*:escala) n, _nomes;
insert into "ProdutoValor"(id,"produtoId","tipoValorId",valor) select 'pv'||p.id, p.id, (select id from "TipoValor" order by padrao desc limit 1), p."precoVenda" from "Produto" p where p.id like 'prd%';
insert into "Saldo"("produtoId","localId",quantidade,"updatedAt") select 'prd'||n, 'loc'||(1+n%38), (n*13)%40, now() from generate_series(1, 2700*:escala) n;
insert into "Saldo"("produtoId","localId",quantidade,"updatedAt") select 'prd'||n, 'loc'||(39+n%2), 1+n%5, now() from generate_series(1, 2700*:escala, 30) n;
insert into "Servico"(id,codigo,nome,preco) select 'srv'||n,'S'||lpad(n::text,4,'0'),(array['INSTALACAO','MANUTENCAO','VISITA TECNICA','CONFIGURACAO','FORMATACAO','LIMPEZA','SUPORTE REMOTO','PROJETO'])[1+n%8]||' '||n, 80+(n*17)%600 from generate_series(1, 100+20*:escala) n;

-- vendas: 90% na principal, 85% concluídas, espalhadas em 36 meses
insert into "Venda"(id,token,"empresaId",numero,tipo,"clienteId","vendedorId",situacao,"situacaoId",data,total,"totalProdutos","totalServicos",canal,"formaPagamentoId","createdAt","updatedAt")
select 'ven'||n, 'tkv'||n, case when n%10=0 then 'emp2' else 'emp1' end, n,
  (case when n%10=0 then 'SERVICO' when n%5<2 then 'BALCAO' else 'PEDIDO' end)::"TipoVenda", case when n%5<2 and n%3=0 then null else 'pes'||(1+(n*7919)%(1500*:escala)) end,
  (array['u_admin','u_vend1','u_vend2'])[1+n%3],
  (case when n%20=0 then 'CANCELADA' when n%20 in (1,2) and n > 3200*:escala*0.97 then 'ABERTA' else 'CONCLUIDA' end)::"SituacaoVenda",
  case when n%20=0 then 'sv_cancelada' when n%20 in (1,2) and n > 3200*:escala*0.97 then 'sv_aberto' else 'sv_concretizada' end,
  now()-((3200*:escala-n)::float*1095/(3200*:escala)||' days')::interval, 0,0,0, (array['Presencial','WhatsApp','Internet'])[1+n%3], 'fp'||(1+n%6),
  now()-((3200*:escala-n)::float*1095/(3200*:escala)||' days')::interval, now()
from generate_series(1, 3200*:escala) n;
insert into "VendaItem"(id,"vendaId","produtoId",quantidade,"valorUnit","custoUnit",subtotal,ordem)
select 'vi'||n||'_'||k, 'ven'||n, 'prd'||(1+(n*31+k*977)%(2700*:escala)), 1+(n+k)%3, 20+(n*13+k*7)%900, (20+(n*13+k*7)%900)*0.6, (1+(n+k)%3)*(20+(n*13+k*7)%900), k
from generate_series(1, 3200*:escala) n, generate_series(1,3) k where n%10<>0 and k <= 1+n%3-(n%2);
insert into "VendaItemServico"(id,"vendaId","servicoId",quantidade,"valorUnit",subtotal)
select 'vs'||n, 'ven'||n, 'srv'||(1+n%100), 1, 100+(n*7)%500, 100+(n*7)%500 from generate_series(1, 3200*:escala) n where n%4=0;
update "Venda" v set "totalProdutos"=coalesce(i.t,0), "totalServicos"=coalesce(s.t,0), total=coalesce(i.t,0)+coalesce(s.t,0)
from (select n from generate_series(1, 3200*:escala) n) g
left join lateral (select sum(subtotal) t from "VendaItem" where "vendaId"='ven'||g.n) i on true
left join lateral (select sum(subtotal) t from "VendaItemServico" where "vendaId"='ven'||g.n) s on true
where v.id='ven'||g.n;
insert into "VendaParcela"(id,"vendaId",numero,vencimento,valor,"formaPagamentoId")
select 'vp'||v.id||'_'||k, v.id, k, (v.data+(k*30||' days')::interval)::date, round(v.total/(1+v.numero%2),2), v."formaPagamentoId" from "Venda" v, generate_series(1,2) k where k<=1+v.numero%2;
insert into "VendaHistorico"(id,"vendaId",descricao,situacao,"usuarioNome","createdAt")
select 'vh'||v.id||'_'||k, v.id, (array['Venda criada','Situação alterada','Financeiro lançado'])[k], 'Concretizada', 'Administrador Teste', v.data from "Venda" v, generate_series(1,3) k where k<=2+v.numero%2;
insert into "VendaPagamento"(id,"vendaId","formaPagamentoId",valor) select 'vg'||v.id, v.id, 'fp'||(1+v.numero%4), v.total from "Venda" v where v.tipo='BALCAO';

-- ordens de serviço: 6% ainda abertas (as mais novas), o resto concluída/faturada
insert into "OrdemServico"(id,token,"empresaId",numero,"clienteId","tecnicoId","tecnicoIds","vendedorId",situacao,"situacaoId",entrada,previsao,saida,prioridade,"tipoAtendimento",total,"formaPagamentoId","createdAt","updatedAt")
select 'os'||n, 'tko'||n, case when n%10=0 then 'emp2' else 'emp1' end, n, 'pes'||(1+(n::bigint*104729)%(1500*:escala)), 'u_tec'||(1+n%3), array['u_tec'||(1+n%3)], 'u_vend'||(1+n%2),
  (case when n > 930*:escala*0.94 then (array['ABERTA','EM_ANDAMENTO','AGUARDANDO_PECA','AGUARDANDO_APROVACAO'])[1+n%4] when n%25=0 then 'CANCELADA' when n%25=1 then 'CONCLUIDA' else 'FATURADA' end)::"SituacaoOs",
  case when n > 930*:escala*0.94 then (array['so_aberto','so_andamento','so_teste','so_faturar'])[1+n%4] when n%25=0 then 'so_cancelada' else 'so_concretizada' end,
  now()-((930*:escala-n)::float*1095/(930*:escala)||' days')::interval,
  now()-((930*:escala-n)::float*1095/(930*:escala)-5||' days')::interval,
  case when n <= 930*:escala*0.94 then now()-((930*:escala-n)::float*1095/(930*:escala)-3||' days')::interval end,
  (array['BAIXA','MEDIA','ALTA','URGENTE'])[1+n%4]::"PrioridadeOs", case when n%3=0 then 'VISITA' else 'MANUTENCAO' end, 0, 'fp'||(1+n%6),
  now()-((930*:escala-n)::float*1095/(930*:escala)||' days')::interval, now()
from generate_series(1, 930*:escala) n;
insert into "OsEquipamento"(id,"osId",equipamento,marca,defeitos) select 'oe'||n,'os'||n,'NOTEBOOK '||n,'DELL','Não liga, cliente relata queda de energia' from generate_series(1, 930*:escala) n;
insert into "OsItemProduto"(id,"osId","produtoId",quantidade,"valorUnit","custoUnit",subtotal,ordem)
select 'oi'||n||'_'||k, 'os'||n, 'prd'||(1+(n*53+k*769)%(2700*:escala)), 1+(n+k)%2, 30+(n*11+k*5)%700, (30+(n*11+k*5)%700)*0.6, (1+(n+k)%2)*(30+(n*11+k*5)%700), k
from generate_series(1, 930*:escala) n, generate_series(1,4) k where k <= 1+n%4;
insert into "OsItemServico"(id,"osId","servicoId",quantidade,"valorUnit",subtotal) select 'osv'||n,'os'||n,'srv'||(1+n%100),1,120+(n*7)%400,120+(n*7)%400 from generate_series(1, 930*:escala) n;
update "OrdemServico" o set "totalProdutos"=i.t, "totalServicos"=s.t, total=i.t+s.t
from (select "osId", sum(subtotal) t from "OsItemProduto" group by 1) i, (select "osId", sum(subtotal) t from "OsItemServico" group by 1) s where i."osId"=o.id and s."osId"=o.id;
insert into "OsHistorico"(id,"osId",descricao,situacao,"usuarioNome","createdAt")
select 'oh'||o.id||'_'||k, o.id, (array['OS aberta','Em andamento','Peça reservada','Concluída','Faturada'])[k], 'Em aberto', 'Técnico Um', o.entrada+(k||' hours')::interval from "OrdemServico" o, generate_series(1,5) k where k<=3+o.numero%3;
insert into "OsParcela"(id,"osId",numero,vencimento,valor,"formaPagamentoId") select 'op'||o.id, o.id, 1, (o.entrada+interval '30 days')::date, o.total, o."formaPagamentoId" from "OrdemServico" o;
insert into "OsTrabalho"(id,"osId",inicio,fim,"iniciadoPor","iniciadoPorId") select 'ot'||o.id, o.id, o.entrada+interval '1 hour', o.entrada+interval '3 hours', 'Técnico Um', o."tecnicoId" from "OrdemServico" o where o.numero%2=0;
insert into "Reserva"(id,"produtoId","localId",quantidade,"origemTipo","origemId","origemItemId",status,"updatedAt")
select 'res'||i.id, i."produtoId", case when o.numero%7=0 then null else 'loc'||(1+o.numero%38) end, i.quantidade, 'OS', o.id, i.id, 'ATIVA', now()
from "OsItemProduto" i join "OrdemServico" o on o.id=i."osId" where o.situacao in ('ABERTA','EM_ANDAMENTO','AGUARDANDO_PECA','AGUARDANDO_APROVACAO');
insert into "Reserva"(id,"produtoId","localId",quantidade,"origemTipo","origemId","origemItemId",status,"updatedAt")
select 'resb'||i.id, i."produtoId", 'loc1', i.quantidade, 'OS', i."osId", i.id, 'BAIXADA', now() from "OsItemProduto" i join "OrdemServico" o on o.id=i."osId" where o.situacao in ('CONCLUIDA','FATURADA');

-- orçamentos e compras
insert into "Orcamento"(id,token,"empresaId",numero,tipo,"clienteId","vendedorId",data,"situacaoId",total,"totalProdutos","createdAt")
select 'orc'||n, 'tkc'||n, case when n%10=0 then 'emp2' else 'emp1' end, n, (case when n%4=0 then 'SERVICO' else 'PRODUTO' end)::"TipoOrcamento", 'pes'||(1+(n::bigint*611953)%(1500*:escala)), 'u_vend'||(1+n%2),
  (now()-((630*:escala-n)::float*1095/(630*:escala)||' days')::interval)::date, (array['so_aberto','so_andamento','so_concretizado','so_cancelado'])[1+(n%7)%4], 100+(n*37)%5000, 100+(n*37)%5000,
  now()-((630*:escala-n)::float*1095/(630*:escala)||' days')::interval
from generate_series(1, 630*:escala) n;
insert into "OrcamentoItem"(id,"orcamentoId","produtoId",quantidade,"valorUnit",subtotal,ordem)
select 'ori'||n||'_'||k,'orc'||n,'prd'||(1+(n*97+k*311)%(2700*:escala)),1,50+(n*k)%800,50+(n*k)%800,k from generate_series(1, 630*:escala) n, generate_series(1,3) k where n%4<>0;
insert into "OrcamentoServico"(id,"orcamentoId","servicoId","valorUnit",subtotal) select 'ors'||n,'orc'||n,'srv'||(1+n%100),200,200 from generate_series(1, 630*:escala) n where n%4=0;
insert into "OrcamentoHistorico"(id,"orcamentoId",descricao,"usuarioNome") select 'orh'||n,'orc'||n,'Orçamento criado','Vendedor Um' from generate_series(1, 630*:escala) n;
insert into "Compra"(id,token,"empresaId",numero,"fornecedorId",data,recebida,"depositoId","situacaoId",total,"totalProdutos","numeroNfe","createdAt")
select 'cmp'||n,'tkp'||n,'emp1',n,'pes'||(12*(1+n%(125*:escala))), (now()-((300*:escala-n)::float*1095/(300*:escala)||' days')::interval)::date, n%15<>0, 'dep1', case when n%15=0 then 'sc_aberto' else 'sc_confirmada' end, 500+(n*91)%9000, 500+(n*91)%9000, (1000+n)::text,
  now()-((300*:escala-n)::float*1095/(300*:escala)||' days')::interval
from generate_series(1, 300*:escala) n;
insert into "CompraItem"(id,"compraId","produtoId","localId",quantidade,"custoUnit",subtotal,ordem)
select 'ci'||n||'_'||k,'cmp'||n,'prd'||(1+(n*41+k*613)%(2700*:escala)),'loc'||(1+k),5,20+(n*k)%300,5*(20+(n*k)%300),k from generate_series(1, 300*:escala) n, generate_series(1,5) k;
insert into "CompraParcela"(id,"compraId",numero,vencimento,valor,"formaPagamentoId") select 'cp'||c.id||'_'||k, c.id, k, c.data+k*30, round(c.total/2,2), 'fp5' from "Compra" c, generate_series(1,2) k;
insert into "CompraHistorico"(id,"compraId",descricao,"usuarioNome") select 'ch'||c.id, c.id, 'Compra lançada', 'Administrador Teste' from "Compra" c;

-- estoque: razão dos movimentos
insert into "MovimentoEstoque"(id,"produtoId","localId",tipo,quantidade,"custoUnit","origemTipo","origemId","usuarioId","createdAt")
select 'mv'||n, 'prd'||(1+(n*7919)%(2700*:escala)), 'loc'||(1+n%38), (case when n%3=0 then 'ENTRADA' else 'SAIDA' end)::"TipoMovimento", 1+n%5, 10+n%300,
  (array['VENDA','OS','COMPRA','AJUSTE'])[1+n%4]::"OrigemDocumento", (array['ven','os','cmp','aj'])[1+n%4]||(1+n%(900*:escala)), 'u_admin',
  now()-((10000*:escala-n)::float*1095/(10000*:escala)||' days')::interval
from generate_series(1, 10000*:escala) n;

-- extrato e financeiro: contas a receber das vendas/OS, a pagar das compras e avulsas; 88% baixadas e conciliadas
insert into "TransacaoBancaria"(id,"contaBancariaId",data,valor,descricao,chave,"dataHora",situacao,"contraparteDocumento","createdAt")
select 'tb'||n, 'cb1', (now()-((4200*:escala-n)::float*1095/(4200*:escala)||' days')::interval)::date, case when n%3=0 then -1 else 1 end*(50+(n*37)%3000),
  (array['PIX RECEBIDO','PIX ENVIADO','PAGAMENTO DE BOLETO','TED RECEBIDA','COMPRA CARTAO','TARIFA'])[1+n%6]||' - '||sobr[1+n%30]||' '||sobr[1+(n*7)%30], 'ch'||n,
  now()-((4200*:escala-n)::float*1095/(4200*:escala)||' days')::interval,
  (case when n > 4200*:escala-150 then 'PENDENTE' when n%50=0 then 'IGNORADA' else 'CONCILIADA' end)::"SituacaoConciliacao", lpad((1+n%(1500*:escala))::text,14,'0'),
  now()-((4200*:escala-n)::float*1095/(4200*:escala)||' days')::interval
from generate_series(1, 4200*:escala) n, _nomes;
insert into "Lancamento"(id,"empresaId",tipo,descricao,"pessoaId","categoriaId","contaBancariaId","formaPagamentoId",valor,vencimento,competencia,"pagoEm","valorPago","origemTipo","origemId","transacaoId","centroCustoId","createdAt","updatedAt")
select 'lr'||v.id, v."empresaId", 'RECEBER', 'Venda nº '||v.numero, v."clienteId", 'cat_r'||(1+v.numero%8), 'cb1', v."formaPagamentoId", v.total, (v.data+interval '30 days')::date, date_trunc('month',v.data)::date,
  case when v.data < now()-interval '45 days' or v.numero%3=0 then (v.data+interval '28 days')::date end, case when v.data < now()-interval '45 days' or v.numero%3=0 then v.total end,
  'VENDA', v.id, case when v.numero%4=0 and v.numero <= 4200*:escala then 'tb'||v.numero end, 'cc'||(1+v.numero%6), v.data, now()
from "Venda" v where v.situacao='CONCLUIDA' and v.numero%2=0;
insert into "Lancamento"(id,"empresaId",tipo,descricao,"pessoaId","categoriaId","contaBancariaId","formaPagamentoId",valor,vencimento,competencia,"pagoEm","valorPago","origemTipo","origemId","createdAt","updatedAt")
select 'lo'||o.id, o."empresaId", 'RECEBER', 'OS nº '||o.numero, o."clienteId", 'cat_r1', 'cb1', o."formaPagamentoId", o.total, (o.entrada+interval '30 days')::date, date_trunc('month',o.entrada)::date,
  case when o.entrada < now()-interval '50 days' then (o.entrada+interval '31 days')::date end, case when o.entrada < now()-interval '50 days' then o.total end, 'OS', o.id, o.entrada, now()
from "OrdemServico" o where o.situacao in ('CONCLUIDA','FATURADA');
insert into "Lancamento"(id,"empresaId",tipo,descricao,"pessoaId","categoriaId","contaBancariaId",valor,vencimento,competencia,"pagoEm","valorPago","origemTipo","origemId",parcela,"totalParcelas","createdAt","updatedAt")
select 'lc'||p.id, 'emp1', 'PAGAR', 'Compra nº '||c.numero, c."fornecedorId", 'cat_p2', 'cb1', p.valor, p.vencimento, date_trunc('month',c.data)::date,
  case when p.vencimento < current_date-5 then p.vencimento end, case when p.vencimento < current_date-5 then p.valor end, 'COMPRA', c.id, p.numero, 2, c."createdAt", now()
from "CompraParcela" p join "Compra" c on c.id=p."compraId";
insert into "Lancamento"(id,"empresaId",tipo,descricao,"pessoaId","categoriaId","contaBancariaId",valor,vencimento,competencia,"pagoEm","valorPago","transacaoId","funcionarioId","createdAt","updatedAt")
select 'lp'||n, case when n%12=0 then 'emp2' else 'emp1' end, 'PAGAR', (array['ALUGUEL','ENERGIA','INTERNET','SALARIO','COMBUSTIVEL','IMPOSTO','CONTADOR','MANUTENCAO'])[1+n%8]||' '||n,
  case when n%8<>3 then 'pes'||(12*(1+n%(125*:escala))) end, 'cat_p'||(1+n%30), 'cb1', 80+(n*53)%4000,
  (now()-((2000*:escala-n)::float*1125/(2000*:escala)-30||' days')::interval)::date, date_trunc('month', now()-((2000*:escala-n)::float*1125/(2000*:escala)-30||' days')::interval)::date,
  case when n < 2000*:escala*0.96 then (now()-((2000*:escala-n)::float*1125/(2000*:escala)-30||' days')::interval)::date end, case when n < 2000*:escala*0.96 then 80+(n*53)%4000 end,
  case when n%3=0 and n < 2000*:escala*0.96 then 'tb'||(n*2+1) end, case when n%8=3 then 'u_tec'||(1+n%3) end,
  now()-((2000*:escala-n)::float*1125/(2000*:escala)||' days')::interval, now()
from generate_series(1, 2000*:escala) n;
insert into "Boleto"(id,"lancamentoId",token,"seuNumero","codigoSolicitacao",situacao,valor,vencimento,"nossoNumero","linhaDigitavel",pdf,"pagoEm","updatedAt")
select 'bol'||row_number() over (), l.id, 'tk'||l.id, 'SN'||l.id, 'cs'||l.id, case when l."pagoEm" is null then 'A_RECEBER' else 'RECEBIDO' end, l.valor, l.vencimento, 'nn'||l.id, repeat('1',47),
  decode(repeat('255044462d312e340a25e2e3cfd30a',2500),'hex'), l."pagoEm", now()
from "Lancamento" l where l.tipo='RECEBER' and l."formaPagamentoId"='fp5';

-- notas fiscais (com XML), auditoria, anexos (fotos da OS), mensagens e contratos
insert into "NotaFiscal"(id,"empresaId",modelo,serie,numero,chave,status,ambiente,"origemTipo","origemId","valorTotal",xml,protocolo,"emitidaEm","destinatarioNome","createdAt","updatedAt")
select 'nf'||v.id, v."empresaId", (case when v.tipo='BALCAO' then 'NFCE' when v.tipo='SERVICO' then 'NFSE' else 'NFE' end)::"ModeloNota", 1, v.numero, lpad(v.numero::text,44,'0'),
  (case when v.numero%40=0 then 'CANCELADA' when v.numero%60=1 then 'REJEITADA' else 'AUTORIZADA' end)::"StatusNota", 'PRODUCAO', 'VENDA', v.id, v.total,
  '<nfeProc><NFe><infNFe>'||repeat('<det><prod><cProd>123</cProd><xProd>PRODUTO DE TESTE</xProd><vProd>10.00</vProd></prod></det>',70)||'</infNFe></NFe></nfeProc>', '135'||v.numero, v.data, 'CLIENTE '||v.numero, v.data, now()
from "Venda" v where v.situacao='CONCLUIDA' and v.numero%10<8;
insert into "RegistroAuditoria"(id,"createdAt","usuarioId","usuarioNome",entidade,"entidadeId",acao,descricao,campos)
select 'ra'||n, now()-((30000*:escala-n)::float*1095/(30000*:escala)||' days')::interval, (array['u_admin','u_vend1','u_tec1'])[1+n%3], 'Administrador Teste',
  (array['Venda','OrdemServico','Lancamento','Produto','Pessoa'])[1+n%5], (array['ven','os','lp','prd','pes'])[1+n%5]||(1+n%(900*:escala)), (array['CRIAR','ALTERAR','ALTERAR','EXCLUIR'])[1+n%4],
  'Alterou o registro '||n, '{"total": ["10.00", "12.00"], "situacao": ["ABERTA", "CONCLUIDA"]}'
from generate_series(1, 30000*:escala) n;
insert into "Anexo"(id,entidade,"entidadeId",nome,tipo,tamanho,dados,"createdAt")
select 'anx'||n, 'OS', 'os'||(930*:escala-n%(200*:escala)), 'foto'||n||'.jpg', 'image/jpeg', 120000, decode(repeat('ffd8ffe000104a46494600010101006000600000',6000),'hex'), now()-(n||' hours')::interval
from generate_series(1, 60*:escala) n;
insert into "MensagemWhatsapp"(id,numero,texto,entidade,"entidadeId",situacao,"empresaId","createdAt")
select 'mw'||n,'5511999990000','Sua OS foi atualizada','OS','os'||(1+n%(930*:escala)),'ENVIADA','emp1', now()-(n||' hours')::interval from generate_series(1, 800*:escala) n;
insert into "Contrato"(id,"empresaId",numero,"clienteId",situacao,"dataInicio","diaVencimento","proximoVencimento",total,"totalServicos","formaPagamentoId","updatedAt")
select 'ctr'||n, case when n%2=0 then 'emp2' else 'emp1' end, n, 'pes'||(n*13), 'ATIVO', current_date-400, 1+n%28, current_date+(n%28), 150+n, 150+n, 'fp5', now() from generate_series(1, 15*:escala) n;
insert into "ContratoServico"(id,"contratoId","servicoId",quantidade,"valorUnit",subtotal) select 'cts'||n,'ctr'||n,'srv1',1,150+n,150+n from generate_series(1, 15*:escala) n;

insert into "Sequencia"(chave,valor) values ('VENDA',3200*:escala),('OS',930*:escala),('ORCAMENTO',630*:escala),('COMPRA',300*:escala) on conflict (chave) do update set valor=excluded.valor;
analyze;
select relname as tabela, n_live_tup as linhas, pg_size_pretty(pg_total_relation_size(relid)) as tamanho from pg_stat_user_tables where n_live_tup>0 order by pg_total_relation_size(relid) desc limit 30;
