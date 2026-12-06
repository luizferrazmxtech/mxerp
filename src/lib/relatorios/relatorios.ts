import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { lojaAtualId, sqlDaLoja } from "@/lib/empresa/loja";
import { atrasada, prazoOs, type PrazoOs } from "@/lib/os/prazo";

/**
 * Relatórios gerenciais. "Vendido" = vendas concretizadas (pela data da venda) + OS concluídas/faturadas
 * (pela data de saída, ou de entrada se não tiver saída), como no painel e na DRE.
 * A receita de cada item já desconta o desconto geral do documento (rateado pelo valor dos itens); o frete
 * não entra (é repasse). Custo = quantidade × custo da peça gravado no item. Serviço não tem custo.
 */
export type Periodo = { de: Date; ate: Date }; // datas civis (meia-noite UTC), inclusive
/** Filtros comuns dos relatórios de venda. A loja vem sempre do contexto (seletor de loja do topo). */
export type FiltroVendas = { vendedorId?: string };

export type ItemVendido = {
  origem: "VENDA" | "OS"; docId: string; numero: number; data: Date; clienteId: string | null; cliente: string | null;
  vendedorId: string | null; vendedor: string | null; tecnicoId: string | null; tecnico: string | null; tipo: "PRODUTO" | "SERVICO";
  /** canal de venda gravado no documento (Presencial, WhatsApp, Mercado Livre…) e o tipo: BALCAO, PEDIDO, SERVICO (venda) ou OS */
  canal: string; tipoDoc: string;
  itemId: string; codigo: string; nome: string; quantidade: number; receita: number; custo: number;
  /** só OS: datas para o prazo (entrada, previsão e saída/faturamento) */
  osEntrada: Date | null; osPrevisao: Date | null; osSaida: Date | null;
};

const local = (col: string) => Prisma.raw(`(${col} AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')::date`);

/** Receita do item, já com a parte dele no desconto geral do documento. */
const RECEITA = Prisma.raw(`it.subtotal * CASE WHEN d.bruto > 0 THEN GREATEST(d.bruto - d.desconto, 0) / d.bruto ELSE 1 END`);

/**
 * Base comum dos relatórios de venda: `cte` com `docs` (vendas concretizadas e OS concluídas/faturadas do período, da
 * loja atual) e `itens`, a junção com os produtos e serviços de cada documento (`FROM docs d ${itens}`). `li` é o filtro por item da loja (OS com os serviços
 * faturados por outra empresa: as peças contam numa e os serviços na outra).
 */
async function baseVendido(p: Periodo, f: FiltroVendas) {
  const fim = new Date(p.ate.getTime() + 86400000);
  // O dia que vale é o de São Paulo, calculado em cima da coluna (o banco não usa índice para isso). Por isso vai
  // junto um corte largo na própria coluna, um dia para cada lado: o índice da data separa o período e a conta
  // exata do dia roda só nesses documentos, em vez de na tabela inteira a cada relatório.
  const largoDe = new Date(p.de.getTime() - 86400000), largoAte = new Date(fim.getTime() + 86400000);
  const largoV = Prisma.sql`v.data >= ${largoDe} AND v.data < ${largoAte} AND `;
  const largoO = Prisma.sql`COALESCE(o.saida, o.entrada) >= ${largoDe} AND COALESCE(o.saida, o.entrada) < ${largoAte} AND `;
  const lv = await sqlDaLoja(`v."empresaId"`);
  // OS com os serviços por outra empresa (ex.: VFX): as peças contam na empresa da OS e os serviços na dos serviços
  const loja = await lojaAtualId();
  const lo = loja ? Prisma.sql` AND (o."empresaId" IS NULL OR o."empresaId" = ${loja} OR o."empresaServicosId" = ${loja})` : Prisma.empty;
  const li = loja ? Prisma.sql` WHERE (CASE WHEN it.tipo = 'SERVICO' THEN d."empServ" ELSE d."empProd" END) IS NULL OR (CASE WHEN it.tipo = 'SERVICO' THEN d."empServ" ELSE d."empProd" END) = ${loja}` : Prisma.empty;
  const vv = f.vendedorId ? Prisma.sql` AND v."vendedorId" = ${f.vendedorId}` : Prisma.empty;
  const vo = f.vendedorId ? Prisma.sql` AND o."vendedorId" = ${f.vendedorId}` : Prisma.empty;
  const curto = fim.getTime() - p.de.getTime() <= 100 * 86400000;
  // Os documentos do período. `bruto` é a coluna do valor bruto (soma dos itens, base do rateio do desconto geral),
  // quando ela sai junto com o documento.
  const docsCom = (brutoV: Prisma.Sql, brutoO: Prisma.Sql) => Prisma.sql`
      SELECT 'VENDA' origem, v.id, v.numero, ${local("v.data")} dia, v."clienteId", v."vendedorId", NULL::text "tecnicoId", v.canal, v.tipo::text "tipoDoc", v.desconto,
             v."empresaId" "empProd", v."empresaId" "empServ",
             NULL::timestamp "osEntrada", NULL::timestamp "osPrevisao", NULL::timestamp "osSaida"${brutoV}
        FROM "Venda" v WHERE v.situacao = 'CONCLUIDA' AND ${largoV}${local("v.data")} >= ${p.de}::date AND ${local("v.data")} < ${fim}::date${lv}${vv}
      UNION ALL
      SELECT 'OS', o.id, o.numero, ${local('COALESCE(o.saida, o.entrada)')}, o."clienteId", o."vendedorId", o."tecnicoId", o.canal, 'OS', o.desconto,
             o."empresaId", COALESCE(o."empresaServicosId", o."empresaId"),
             o.entrada, o.previsao, o.saida${brutoO}
        FROM "OrdemServico" o WHERE o.situacao IN ('CONCLUIDA','FATURADA') AND ${largoO}${local('COALESCE(o.saida, o.entrada)')} >= ${p.de}::date AND ${local('COALESCE(o.saida, o.entrada)')} < ${fim}::date${lo}${vo}`;
  const docsSemBruto = docsCom(Prisma.empty, Prisma.empty);
  // Todos os itens, de todos os documentos, numa lista só (período longo)
  const todosItens = Prisma.sql`
      SELECT 'VENDA' origem, i."vendaId" doc, 'PRODUTO' tipo, i."produtoId" item, i.quantidade, i.subtotal, i.quantidade * i."custoUnit" custo FROM "VendaItem" i
      UNION ALL SELECT 'VENDA', s."vendaId", 'SERVICO', s."servicoId", s.quantidade, s.subtotal, 0 FROM "VendaItemServico" s
      UNION ALL SELECT 'OS', i."osId", 'PRODUTO', i."produtoId", i.quantidade, i.subtotal, i.quantidade * i."custoUnit" FROM "OsItemProduto" i
      UNION ALL SELECT 'OS', s."osId", 'SERVICO', s."servicoId", s.quantidade, s.subtotal, 0 FROM "OsItemServico" s`;
  const juntaTodos = Prisma.sql`JOIN (${todosItens}
    ) it ON it.origem = d.origem AND it.doc = d.id`;
  // Os itens de um documento, buscados pelo índice dele (período curto)
  const itensDoDoc = Prisma.sql`
      SELECT 'PRODUTO' tipo, i."produtoId" item, i.quantidade, i.subtotal, i.quantidade * i."custoUnit" custo FROM "VendaItem" i WHERE d.origem = 'VENDA' AND i."vendaId" = d.id
      UNION ALL SELECT 'SERVICO', s."servicoId", s.quantidade, s.subtotal, 0 FROM "VendaItemServico" s WHERE d.origem = 'VENDA' AND s."vendaId" = d.id
      UNION ALL SELECT 'PRODUTO', i."produtoId", i.quantidade, i.subtotal, i.quantidade * i."custoUnit" FROM "OsItemProduto" i WHERE d.origem = 'OS' AND i."osId" = d.id
      UNION ALL SELECT 'SERVICO', s."servicoId", s.quantidade, s.subtotal, 0 FROM "OsItemServico" s WHERE d.origem = 'OS' AND s."osId" = d.id`;
  // O valor bruto vai somado documento a documento, pelo índice.
  const cte = Prisma.sql`
    WITH docs AS (${docsCom(
      Prisma.sql`,
             COALESCE((SELECT SUM(subtotal) FROM "VendaItem" WHERE "vendaId" = v.id), 0) + COALESCE((SELECT SUM(subtotal) FROM "VendaItemServico" WHERE "vendaId" = v.id), 0) bruto`,
      Prisma.sql`,
             COALESCE((SELECT SUM(subtotal) FROM "OsItemProduto" WHERE "osId" = o.id), 0) + COALESCE((SELECT SUM(subtotal) FROM "OsItemServico" WHERE "osId" = o.id), 0)`)}
    )`;
  // Itens de cada documento. Em período curto (até ~3 meses) vão buscados pelo índice do documento (LATERAL): como
  // lista única de todos os itens juntada aos documentos, o banco lia as quatro tabelas de itens inteiras até para
  // o relatório de um dia. Em período longo (12 meses, "Todos") ler as tabelas uma vez é o mais rápido (medido:
  // 12 meses em 160 ms contra 230 ms buscando documento a documento), e aí fica a junção com a lista única.
  // Tentado e desfeito: tirar o valor bruto da mesma leitura dos itens. Com a soma dos itens numa lista à parte,
  // o banco chegou a refazer a lista inteira para cada documento (70 s num relatório de 12 meses); por janela na
  // própria junção não há esse risco, mas o ganho foi de 5% e não pagava a complicação.
  const itens = curto
    ? Prisma.sql`JOIN LATERAL (${itensDoDoc}
    ) it ON TRUE`
    : juntaTodos;
  return { cte, itens, li, curto, loja, itensDoDoc, juntaTodos, docsSemBruto };
}

export async function itensVendidos(p: Periodo, f: FiltroVendas = {}): Promise<ItemVendido[]> {
  const { cte, itens, li } = await baseVendido(p, f);
  const rows = await prisma.$queryRaw<ItemVendido[]>`${cte}
    SELECT d.origem, d.id "docId", d.numero, d.dia::timestamp AT TIME ZONE 'UTC' "data", d."clienteId", c.nome cliente,
           d."vendedorId", u.nome vendedor, d."tecnicoId", t.nome tecnico, d.canal, d."tipoDoc", it.tipo, it.item "itemId",
           d."osEntrada", d."osPrevisao", d."osSaida",
           COALESCE(pr.codigo, sv.codigo, '') codigo, COALESCE(pr.nome, sv.nome, '') nome, it.quantidade::float quantidade,
           (${RECEITA})::float receita,
           it.custo::float custo
      FROM docs d ${itens}
      LEFT JOIN "Pessoa" c ON c.id = d."clienteId"
      LEFT JOIN "Usuario" u ON u.id = d."vendedorId"
      LEFT JOIN "Usuario" t ON t.id = d."tecnicoId"
      LEFT JOIN "Produto" pr ON it.tipo = 'PRODUTO' AND pr.id = it.item
      LEFT JOIN "Servico" sv ON it.tipo = 'SERVICO' AND sv.id = it.item${li}
     ORDER BY d.dia, d.numero`;
  return rows;
}

/**
 * Receita e custo do que foi vendido, somados por mês (chave "AAAA-MM", pelo dia em São Paulo): a mesma conta de
 * itensVendidos, feita no banco. É o que o gráfico dos 12 meses precisa: antes ele buscava item por item de dois
 * anos de vendas e OS (com cliente, vendedor e produto de cada um) só para somar por mês.
 */
export async function vendidoPorMes(p: Periodo, f: FiltroVendas = {}): Promise<Map<string, { receita: number; custo: number }>> {
  const { cte, itens, li } = await baseVendido(p, f);
  const rows = await prisma.$queryRaw<{ mes: string; receita: number; custo: number }[]>`${cte}
    SELECT to_char(d.dia, 'YYYY-MM') mes, SUM(${RECEITA})::float receita, SUM(it.custo)::float custo
      FROM docs d ${itens}${li}
     GROUP BY 1`;
  return new Map(rows.map((r) => [r.mes, { receita: r.receita, custo: r.custo }]));
}

/** Uma linha de vendidoPorGrupo: os documentos de um canal, tipo e técnico, com o que renderam. */
export type GrupoVendido = { origem: "VENDA" | "OS"; canal: string | null; tipoDoc: string; tecnicoId: string | null; tecnico: string | null; receita: number; servicos: number; documentos: number };

/**
 * A mesma conta de itensVendidos, somada no banco por origem, canal, tipo de documento e técnico (`servicos` é a
 * parte da receita que veio de serviços). Cada documento cai num grupo só, então dá para somar os grupos por canal,
 * por tipo ou por técnico. É o que o relatório de operação precisa: antes ele trazia item por item do período, duas
 * vezes, só para somar.
 */
export async function vendidoPorGrupo(p: Periodo, f: FiltroVendas = {}): Promise<GrupoVendido[]> {
  const { cte, itens, li } = await baseVendido(p, f);
  return prisma.$queryRaw<GrupoVendido[]>`${cte}
    SELECT d.origem, d.canal, d."tipoDoc", d."tecnicoId", MAX(t.nome) tecnico,
           SUM(${RECEITA})::float receita, COALESCE(SUM(${RECEITA}) FILTER (WHERE it.tipo = 'SERVICO'), 0)::float servicos,
           COUNT(DISTINCT d.id)::int documentos
      FROM docs d ${itens}
      LEFT JOIN "Usuario" t ON t.id = d."tecnicoId"${li}
     GROUP BY d.origem, d.canal, d."tipoDoc", d."tecnicoId"`;
}

/** Um documento vendido (venda concretizada ou OS concluída/faturada) com os itens já somados no banco. */
export type DocVendido = {
  origem: "VENDA" | "OS"; docId: string; numero: number; data: Date; clienteId: string | null; cliente: string | null;
  vendedorId: string | null; vendedor: string | null; tecnicoId: string | null; canal: string | null;
  quantidade: number; receita: number; custo: number;
  /** parte da receita que veio de produtos (o resto é serviço) */
  produtos: number;
  osEntrada: Date | null; osPrevisao: Date | null; osSaida: Date | null;
};

/**
 * A mesma conta de itensVendidos, somada no banco por documento, na mesma ordem (dia e número). É a base dos
 * relatórios que não mostram item por item (lucro por venda/OS, cliente ou vendedor, comissões, curva ABC de
 * clientes, painel): com o período "Todos", trazer cada item com cliente, vendedor, produto e serviço era o
 * triplo de linhas, cada uma com cinco junções, só para o servidor somar de novo.
 */
export async function docsVendidos(p: Periodo, f: FiltroVendas = {}): Promise<DocVendido[]> {
  const b = await baseVendido(p, f);
  // Uma soma só por documento, separada em produtos e serviços. A receita do item é o subtotal vezes o fator do
  // desconto geral do documento, e o fator é o mesmo para todos os itens dele: somar os subtotais e multiplicar
  // uma vez dá exatamente o mesmo número, sem juntar os itens aos documentos duas vezes (uma para achar o valor
  // bruto, outra para somar).
  const somas = Prisma.sql`SUM(it.subtotal) bt,
             COALESCE(SUM(it.subtotal) FILTER (WHERE it.tipo = 'PRODUTO'), 0) sp, COALESCE(SUM(it.subtotal) FILTER (WHERE it.tipo = 'SERVICO'), 0) ss,
             COALESCE(SUM(it.quantidade) FILTER (WHERE it.tipo = 'PRODUTO'), 0) qp, COALESCE(SUM(it.quantidade) FILTER (WHERE it.tipo = 'SERVICO'), 0) qs,
             COALESCE(SUM(it.custo) FILTER (WHERE it.tipo = 'PRODUTO'), 0) cp,
             COUNT(*) FILTER (WHERE it.tipo = 'PRODUTO') np, COUNT(*) FILTER (WHERE it.tipo = 'SERVICO') ns`;
  // OS com os serviços por outra empresa: nesta empresa contam só as peças ou só os serviços (o `li` das outras consultas)
  const p0 = b.loja ? Prisma.sql`(d."empProd" IS NULL OR d."empProd" = ${b.loja})` : Prisma.sql`TRUE`;
  const s0 = b.loja ? Prisma.sql`(d."empServ" IS NULL OR d."empServ" = ${b.loja})` : Prisma.sql`TRUE`;
  // As duas formas abaixo têm uma junção só entre documentos e itens, de propósito. O banco erra muito a conta de
  // quantos documentos o período tem (a data passa pelo fuso), e depois de repetir a consulta algumas vezes ele
  // troca para um plano que nem olha as datas. Com documentos de um lado e a soma pronta do outro, esse plano
  // refazia a soma inteira para cada documento: o mês passava de 15 ms para 850 ms na sexta vez que abria.
  const somados = b.curto
    // Período curto: a soma de cada documento sai dos itens dele, pelo índice.
    ? Prisma.sql`
      SELECT d.*, t.* FROM (${b.docsSemBruto}
      ) d CROSS JOIN LATERAL (
        SELECT ${somas} FROM (${b.itensDoDoc}
        ) it
      ) t`
    // Período longo: as tabelas de itens são lidas uma vez e somadas por documento.
    : Prisma.sql`
      SELECT ANY_VALUE(d.origem) origem, ANY_VALUE(d.id) id, ANY_VALUE(d.numero) numero, ANY_VALUE(d.dia) dia, ANY_VALUE(d."clienteId") "clienteId", ANY_VALUE(d."vendedorId") "vendedorId",
             ANY_VALUE(d."tecnicoId") "tecnicoId", ANY_VALUE(d.canal) canal, ANY_VALUE(d.desconto) desconto, ANY_VALUE(d."empProd") "empProd", ANY_VALUE(d."empServ") "empServ",
             ANY_VALUE(d."osEntrada") "osEntrada", ANY_VALUE(d."osPrevisao") "osPrevisao", ANY_VALUE(d."osSaida") "osSaida",
             ${somas}
        FROM (${b.docsSemBruto}
        ) d ${b.juntaTodos}
       GROUP BY d.id COLLATE "C", d.origem`;
  return prisma.$queryRaw<DocVendido[]>`
    SELECT d.origem, d.id "docId", d.numero, d.dia::timestamp AT TIME ZONE 'UTC' "data", d."clienteId", c.nome cliente,
           d."vendedorId", u.nome vendedor, d."tecnicoId", d.canal, d."osEntrada", d."osPrevisao", d."osSaida",
           (x.qp + x.qs)::float quantidade, ((x.sp + x.ss) * x.fator)::float receita, x.cp::float custo, (x.sp * x.fator)::float produtos
      FROM (${somados}
      ) d
      CROSS JOIN LATERAL (
        SELECT CASE WHEN ${p0} THEN d.sp ELSE 0 END sp, CASE WHEN ${s0} THEN d.ss ELSE 0 END ss,
               CASE WHEN ${p0} THEN d.qp ELSE 0 END qp, CASE WHEN ${s0} THEN d.qs ELSE 0 END qs, CASE WHEN ${p0} THEN d.cp ELSE 0 END cp,
               CASE WHEN d.bt > 0 THEN GREATEST(d.bt - d.desconto, 0) / d.bt ELSE 1 END fator
      ) x
      LEFT JOIN "Pessoa" c ON c.id = d."clienteId"
      LEFT JOIN "Usuario" u ON u.id = d."vendedorId"
     WHERE (${p0} AND d.np > 0) OR (${s0} AND d.ns > 0)
     ORDER BY d.dia, d.numero, d.origem, d.id`;
}

/** Um produto ou serviço com tudo o que vendeu no período. */
export type ItemSomado = { tipo: "PRODUTO" | "SERVICO"; itemId: string; codigo: string; nome: string; quantidade: number; receita: number; custo: number; documentos: number };

/**
 * A mesma conta de itensVendidos, somada no banco por produto e por serviço, na ordem em que cada um aparece pela
 * primeira vez no período (a mesma em que a soma item por item os encontrava).
 */
export async function itensSomados(p: Periodo, f: FiltroVendas = {}): Promise<ItemSomado[]> {
  const { cte, itens, li } = await baseVendido(p, f);
  return prisma.$queryRaw<ItemSomado[]>`${cte}, soma AS (
      SELECT it.tipo, it.item, SUM(it.quantidade) quantidade, SUM(${RECEITA}) receita, SUM(it.custo) custo,
             COUNT(DISTINCT d.origem || ':' || d.id)::int documentos,
             MIN(to_char(d.dia, 'YYYYMMDD') || lpad(d.numero::text, 12, '0')) ordem
        FROM docs d ${itens}${li}
       GROUP BY it.tipo, it.item
    )
    SELECT s.tipo, s.item "itemId", COALESCE(pr.codigo, sv.codigo, '') codigo, COALESCE(pr.nome, sv.nome, '') nome,
           s.quantidade::float quantidade, s.receita::float receita, s.custo::float custo, s.documentos
      FROM soma s
      LEFT JOIN "Produto" pr ON s.tipo = 'PRODUTO' AND pr.id = s.item
      LEFT JOIN "Servico" sv ON s.tipo = 'SERVICO' AND sv.id = s.item
     ORDER BY s.ordem, s.tipo, s.item`;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** Faturamento e lucro ao longo do período: por dia até 62 dias, senão por mês. */
export function evolucao(p: Periodo, itens: { data: Date; receita: number; custo: number }[]) {
  const dias = Math.round((p.ate.getTime() - p.de.getTime()) / 86400000) + 1;
  const porDia = dias <= 62;
  const chaves: string[] = [];
  if (porDia) for (let d = 0; d < dias; d++) chaves.push(new Date(p.de.getTime() + d * 86400000).toISOString().slice(0, 10));
  else {
    // só os meses com movimento no começo (para "todo o período" não abrir 5 anos vazios)
    const primeiro = itens.length ? itens.reduce((m, i) => (new Date(i.data) < m ? new Date(i.data) : m), new Date(p.ate)) : p.de;
    const ini = new Date(Date.UTC(primeiro.getUTCFullYear(), primeiro.getUTCMonth(), 1));
    const agora = new Date();
    const fim = p.ate < agora ? p.ate : agora; // não abre meses futuros vazios
    for (let d = ini; d <= fim; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) chaves.push(d.toISOString().slice(0, 7));
  }
  const m = new Map(chaves.map((c) => [c, { receita: 0, lucro: 0 }]));
  for (const i of itens) {
    const c = new Date(i.data).toISOString().slice(0, porDia ? 10 : 7);
    const g = m.get(c);
    if (g) { g.receita += i.receita; g.lucro += i.receita - i.custo; }
  }
  return { porDia, pontos: chaves.map((c) => ({ chave: c, receita: r2(m.get(c)!.receita), lucro: r2(m.get(c)!.lucro) })) };
}

export type LinhaLucro = { chave: string; rotulo: string; detalhe?: string; href?: string; quantidade: number; receita: number; custo: number; lucro: number; margem: number; documentos: number;
  /** só na visão por venda/OS, para OS: quanto demorou em relação à previsão */
  prazo?: PrazoOs };

export type AgruparLucro = "documento" | "cliente" | "vendedor" | "produto" | "servico";

/** Lucro bruto (receita − custo das peças) do período, agrupado. As somas vêm prontas do banco (docsVendidos, itensSomados). */
export async function relatorioLucro(p: Periodo, por: AgruparLucro = "documento", f: FiltroVendas = {}) {
  const porItem = por === "produto" || por === "servico";
  const [docs, somados] = await Promise.all([docsVendidos(p, f), porItem ? itensSomados(p, f) : null]);
  type Grupo = Omit<LinhaLucro, "lucro" | "margem">;
  const pronta = (g: Grupo): LinhaLucro => ({
    ...g, quantidade: Math.round(g.quantidade * 1e4) / 1e4, receita: r2(g.receita), custo: r2(g.custo), lucro: r2(g.receita - g.custo),
    margem: g.receita > 0 ? (g.receita - g.custo) / g.receita : 0,
  });
  let linhas: LinhaLucro[];
  if (somados) {
    const tipo = por === "produto" ? "PRODUTO" : "SERVICO";
    linhas = somados.filter((i) => i.tipo === tipo).map((i) => pronta({ chave: i.itemId, rotulo: i.nome, detalhe: i.codigo, href: undefined, quantidade: i.quantidade, receita: i.receita, custo: i.custo, documentos: i.documentos }));
  } else if (por === "documento") {
    linhas = docs.map((d) => pronta({
      chave: `${d.origem}:${d.docId}`, rotulo: `${d.origem === "OS" ? "OS" : "Venda"} nº ${d.numero}`, detalhe: d.cliente ?? "Sem cliente", href: d.origem === "OS" ? `/os/${d.docId}` : `/vendas/${d.docId}`,
      quantidade: d.quantidade, receita: d.receita, custo: d.custo, documentos: 1,
      prazo: d.origem === "OS" && d.osEntrada ? prazoOs({ entrada: d.osEntrada, previsao: d.osPrevisao, saida: d.osSaida }) : undefined,
    }));
  } else {
    const grupos = new Map<string, Grupo>();
    for (const d of docs) {
      const [chave, rotulo, href] = por === "cliente"
        ? [d.clienteId ?? "-", d.cliente ?? "Sem cliente", d.clienteId ? `/clientes/${d.clienteId}` : undefined]
        : [d.vendedorId ?? "-", d.vendedor ?? "Sem vendedor", undefined];
      let g = grupos.get(chave);
      if (!g) grupos.set(chave, g = { chave, rotulo, detalhe: undefined, href, quantidade: 0, receita: 0, custo: 0, documentos: 0, prazo: undefined });
      g.quantidade += d.quantidade; g.receita += d.receita; g.custo += d.custo; g.documentos += 1;
    }
    linhas = [...grupos.values()].map(pronta);
  }
  if (por !== "documento") linhas.sort((a, b) => b.receita - a.receita);
  const receita = r2(docs.reduce((s, d) => s + d.receita, 0));
  const custo = r2(docs.reduce((s, d) => s + d.custo, 0));
  const produtos = r2(docs.reduce((s, d) => s + d.produtos, 0));
  // OS do período que passaram da previsão (conta uma vez por OS, em qualquer visão)
  const prazos = docs.filter((d) => d.origem === "OS" && d.osEntrada).map((d) => prazoOs({ entrada: d.osEntrada!, previsao: d.osPrevisao, saida: d.osSaida }));
  const fora = prazos.filter(atrasada);
  return {
    linhas,
    prazo: { os: prazos.length, atrasadas: fora.length, mediaDias: fora.length ? Math.round(fora.reduce((s, x) => s + x.dias, 0) / fora.length) : 0, maiorDias: fora.reduce((m, x) => Math.max(m, x.dias), 0) },
    evolucao: evolucao(p, docs),
    totais: { documentos: docs.length, receita, custo, lucro: r2(receita - custo), margem: receita > 0 ? (receita - custo) / receita : 0, ticket: docs.length ? r2(receita / docs.length) : 0, produtos, servicos: r2(receita - produtos) },
  };
}

export type CriterioAbc = "valor" | "quantidade" | "lucro";
export type LinhaAbc = { chave: string; rotulo: string; detalhe?: string; valor: number; quantidade: number; lucro: number; base: number; pct: number; acumulado: number; classe: "A" | "B" | "C" };

/** Curva ABC: A = itens que somam os primeiros 80% do critério, B = até 95%, C = o resto. */
export function classificarAbc<T extends { base: number }>(linhas: T[], limiteA = 0.8, limiteB = 0.95) {
  const ord = [...linhas].sort((a, b) => b.base - a.base);
  const total = ord.reduce((s, l) => s + Math.max(l.base, 0), 0);
  let acum = 0;
  return ord.map((l) => {
    const antes = acum;
    acum += Math.max(l.base, 0);
    const pct = total ? Math.max(l.base, 0) / total : 0;
    // o item entra na classe da faixa em que COMEÇA (o primeiro item é sempre A)
    const classe: "A" | "B" | "C" = total && antes / total < limiteA ? "A" : total && antes / total < limiteB ? "B" : "C";
    return { ...l, pct, acumulado: total ? acum / total : 0, classe };
  });
}

export async function curvaAbc(p: Periodo, por: "produtos" | "clientes" | "servicos", criterio: CriterioAbc = "valor", f: FiltroVendas = {}) {
  // somas prontas do banco: por cliente a partir dos documentos, por produto ou serviço direto
  const m = new Map<string, { chave: string; rotulo: string; detalhe?: string; valor: number; quantidade: number; lucro: number }>();
  if (por === "clientes") {
    for (const d of await docsVendidos(p, f)) {
      const chave = d.clienteId ?? "-";
      let g = m.get(chave);
      if (!g) m.set(chave, g = { chave, rotulo: d.cliente ?? "Sem cliente", detalhe: undefined, valor: 0, quantidade: 0, lucro: 0 });
      g.valor += d.receita; g.quantidade += d.quantidade; g.lucro += d.receita - d.custo;
    }
  } else {
    const tipo = por === "produtos" ? "PRODUTO" : "SERVICO";
    for (const i of await itensSomados(p, f)) if (i.tipo === tipo) m.set(i.itemId, { chave: i.itemId, rotulo: i.nome, detalhe: i.codigo, valor: i.receita, quantidade: i.quantidade, lucro: i.receita - i.custo });
  }
  const linhas = classificarAbc([...m.values()].map((g) => ({ ...g, valor: r2(g.valor), lucro: r2(g.lucro), base: criterio === "quantidade" ? g.quantidade : criterio === "lucro" ? g.lucro : g.valor })));
  const resumo = (["A", "B", "C"] as const).map((c) => {
    const ls = linhas.filter((l) => l.classe === c);
    return { classe: c, itens: ls.length, base: ls.reduce((s, l) => s + l.base, 0), pctItens: linhas.length ? ls.length / linhas.length : 0 };
  });
  return { linhas: linhas as LinhaAbc[], resumo };
}

// ───────────── comissões ─────────────

export type LinhaComissao = {
  origem: "VENDA" | "OS"; docId: string; numero: number; data: Date; cliente: string | null; base: number; percentual: number;
  comissao: number; recebido: number; totalReceber: number; liberada: number; regra: string;
};

const REGRA: Record<string, string> = {
  GERADO_FINANCEIRO: "integral ao gerar o financeiro", PRIMEIRA_PARCELA: "integral ao receber a 1ª parcela",
  ULTIMA_PARCELA: "integral ao receber a última parcela", PARCIAL: "proporcional ao recebido",
};

/**
 * Comissão por funcionário: vendas (vendedor) e OS (vendedor; se a OS não tem vendedor, o técnico).
 * Base = valor dos itens com o desconto geral (sem frete). % do cadastro do funcionário.
 * Liberação conforme o cadastro: integral ao gerar financeiro, na 1ª parcela, na última, ou proporcional ao recebido.
 */
export async function relatorioComissoes(p: Periodo, usuarioId?: string) {
  // a base de cada documento já vem somada do banco
  const docs = new Map((await docsVendidos(p)).map((d) => [`${d.origem}:${d.docId}`,
    { origem: d.origem, docId: d.docId, numero: d.numero, data: d.data, cliente: d.cliente, funcionario: d.vendedorId ?? (d.origem === "OS" ? d.tecnicoId : null), base: d.receita }] as const));
  const usuarios = await prisma.usuario.findMany({ where: { id: { in: [...new Set([...docs.values()].map((d) => d.funcionario).filter(Boolean) as string[])] } }, select: { id: true, nome: true, comissao: true, liberacaoComissao: true } });
  // só os documentos de quem tem comissão a mostrar (os outros são descartados logo abaixo)
  const comFuncionario = [...docs.values()].filter((d) => d.funcionario && (!usuarioId || d.funcionario === usuarioId));
  const idsDe = (origem: "VENDA" | "OS") => comFuncionario.filter((d) => d.origem === origem).map((d) => d.docId);
  const lancs = await prisma.$queryRaw<{ origemTipo: string; origemId: string; valor: number; pagoEm: Date | null }[]>`
    SELECT "origemTipo"::text "origemTipo", "origemId", valor::float valor, "pagoEm" FROM "Lancamento"
     WHERE tipo = 'RECEBER' AND (("origemTipo" = 'VENDA' AND "origemId" = ANY(${idsDe("VENDA")}::text[])) OR ("origemTipo" = 'OS' AND "origemId" = ANY(${idsDe("OS")}::text[])))
           ${await sqlDaLoja(`"empresaId"`)}
     ORDER BY parcela`;
  // parcelas de cada documento (antes procurava em todos os lançamentos para cada documento: 40 mil × 50 mil comparações)
  const lancsDe = new Map<string, typeof lancs>();
  for (const l of lancs) {
    const k = `${l.origemTipo}:${l.origemId}`, g = lancsDe.get(k);
    if (g) g.push(l); else lancsDe.set(k, [l]);
  }
  const usuarioDe = new Map(usuarios.map((u) => [u.id, u]));
  const porFunc = new Map<string, { usuarioId: string; nome: string; percentual: number; regra: string; linhas: LinhaComissao[] }>();
  for (const d of comFuncionario) {
    const u = usuarioDe.get(d.funcionario!);
    if (!u) continue;
    const pct = Number(u.comissao ?? 0);
    const ls = lancsDe.get(`${d.origem}:${d.docId}`) ?? [];
    const total = ls.reduce((s, l) => s + Number(l.valor), 0);
    const recebido = ls.reduce((s, l) => s + (l.pagoEm ? Number(l.valor) : 0), 0);
    const comissao = r2((d.base * pct) / 100);
    const lib = u.liberacaoComissao;
    const fracao = !ls.length ? 0
      : lib === "GERADO_FINANCEIRO" ? 1
      : lib === "PRIMEIRA_PARCELA" ? (ls[0].pagoEm ? 1 : 0)
      : lib === "ULTIMA_PARCELA" ? (ls.every((l) => l.pagoEm) ? 1 : 0)
      : total > 0 ? Math.min(1, recebido / total) : 0;
    const f = porFunc.get(u.id) ?? { usuarioId: u.id, nome: u.nome, percentual: pct, regra: REGRA[lib], linhas: [] };
    f.linhas.push({ origem: d.origem, docId: d.docId, numero: d.numero, data: d.data, cliente: d.cliente, base: r2(d.base), percentual: pct, comissao, recebido: r2(recebido), totalReceber: r2(total), liberada: r2(comissao * fracao), regra: REGRA[lib] });
    porFunc.set(u.id, f);
  }
  return [...porFunc.values()].map((f) => ({
    ...f, base: r2(f.linhas.reduce((s, l) => s + l.base, 0)), comissao: r2(f.linhas.reduce((s, l) => s + l.comissao, 0)), liberada: r2(f.linhas.reduce((s, l) => s + l.liberada, 0)),
  })).sort((a, b) => b.comissao - a.comissao);
}

// ───────────── tempo de OS ─────────────

export type TempoSituacao = { situacao: string; horas: number; vezes: number; media: number };

/**
 * Situação × tempo: para as OS que saíram no período, quanto tempo cada uma ficou em cada situação
 * (pelo histórico de mudanças) e o tempo total da entrada até a saída, também por técnico.
 */
export async function tempoOs(p: Periodo) {
  const fim = new Date(p.ate.getTime() + 86400000);
  const de = new Date(p.de.getTime() + 3 * 3600000), ate = new Date(fim.getTime() + 3 * 3600000);
  const lo = await sqlDaLoja(`o."empresaId"`);
  const entregues = Prisma.sql`o.situacao IN ('CONCLUIDA','FATURADA') AND o.saida >= ${de} AND o.saida < ${ate}${lo}`;
  // As OS vêm numa consulta enxuta e o tempo em cada situação já vem somado do banco. Antes vinha o histórico
  // inteiro de cada OS para somar aqui: com o período "Todos" eram 37 mil linhas de histórico montadas uma a uma
  // (0,5 s) para chegar a meia dúzia de somas.
  const [oss, sits] = await Promise.all([
    prisma.$queryRaw<{ id: string; numero: number; cliente: string; tecnicoId: string | null; tecnico: string | null; entrada: Date; saida: Date; previsao: Date | null }[]>`
      SELECT o.id, o.numero, c.nome cliente, o."tecnicoId", t.nome tecnico, o.entrada, o.saida, o.previsao
        FROM "OrdemServico" o JOIN "Pessoa" c ON c.id = o."clienteId" LEFT JOIN "Usuario" t ON t.id = o."tecnicoId"
       WHERE ${entregues}
       ORDER BY o.saida, o.id`,
    // Cada troca de situação abre um trecho que vai até a troca seguinte (ou até a saída da OS). Lançamentos
    // seguidos na mesma situação contam como um trecho só. O histórico é juntado à OS uma vez só, e a saída vai
    // junto na mesma linha, para o banco não ter duas listas grandes para casar.
    prisma.$queryRaw<{ situacao: string; horas: number; vezes: number }[]>`
      SELECT m.situacao, (SUM(EXTRACT(EPOCH FROM (m.ate - m.ini))) / 3600)::float8 horas, COUNT(*)::int vezes
        FROM (
          SELECT x.situacao, x."createdAt" ini, COALESCE(LEAD(x."createdAt") OVER (PARTITION BY x."osId" ORDER BY x."createdAt", x.id), x.saida) ate
            FROM (
              SELECT h.id, h."osId", h.situacao, h."createdAt", o.saida, LAG(h.situacao) OVER (PARTITION BY h."osId" ORDER BY h."createdAt", h.id) ant
                FROM "OrdemServico" o JOIN "OsHistorico" h ON h."osId" = o.id AND h.situacao IS NOT NULL
               WHERE ${entregues}
            ) x
           WHERE x.ant IS NULL OR x.ant <> x.situacao
        ) m
       WHERE m.ate > m.ini
       GROUP BY m.situacao`,
  ]);
  const porTec = new Map<string, { tecnico: string; os: number; horas: number; atrasadas: number }>();
  const linhas = oss.map((o) => {
    const horas = (o.saida.getTime() - o.entrada.getTime()) / 3600000;
    const atrasada = !!o.previsao && o.saida > o.previsao;
    const t = porTec.get(o.tecnicoId ?? "-") ?? { tecnico: o.tecnico ?? "Sem técnico", os: 0, horas: 0, atrasadas: 0 };
    t.os += 1; t.horas += horas; if (atrasada) t.atrasadas += 1;
    porTec.set(o.tecnicoId ?? "-", t);
    return { id: o.id, numero: o.numero, cliente: o.cliente, tecnico: o.tecnico, entrada: o.entrada, saida: o.saida, previsao: o.previsao, horas, atrasada };
  });
  const ordenadas = linhas.map((l) => l.horas).sort((a, b) => a - b);
  const mediana = ordenadas.length ? (ordenadas.length % 2 ? ordenadas[(ordenadas.length - 1) / 2] : (ordenadas[ordenadas.length / 2 - 1] + ordenadas[ordenadas.length / 2]) / 2) : 0;
  return {
    linhas,
    situacoes: sits.map((s) => ({ situacao: s.situacao, horas: s.horas, vezes: s.vezes, media: s.horas / s.vezes })).sort((a, b) => b.horas - a.horas || a.situacao.localeCompare(b.situacao)) as TempoSituacao[],
    tecnicos: [...porTec.values()].map((t) => ({ ...t, media: t.horas / t.os })).sort((a, b) => b.os - a.os),
    resumo: { os: linhas.length, mediaHoras: linhas.length ? linhas.reduce((s, l) => s + l.horas, 0) / linhas.length : 0, medianaHoras: mediana, atrasadas: linhas.filter((l) => l.atrasada).length },
  };
}

/** "3 d 4 h", "5 h 20 min". */
export function duracao(horas: number) {
  if (!(horas > 0)) return "—";
  const min = Math.round(horas * 60);
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  return d ? `${d} d ${h} h` : h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`;
}
