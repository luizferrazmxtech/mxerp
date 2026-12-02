import { Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import { ATIVOS as BOLETOS_ATIVOS } from "@/lib/financeiro/boletos";
import { cancelarRecebimentos, dividirParcelas, somarMeses } from "@/lib/financeiro/lancamentos";
import { categoria, garantirPadroes } from "@/lib/financeiro/padroes";
import { centroPorNome } from "@/lib/financeiro/plano";
import { TAXAS_ROUTE66 } from "@/lib/financeiro/taxasCartao";
import { origemPelaDescricao } from "@/lib/financeiro/origem";
import { diaSP } from "@/lib/datas";

/**
 * Carteira de fornecedores (ex.: Passalacqua Tech, Route 66), como o Luiz trabalha: a compra é lançada com uma forma
 * de pagamento marcada como carteira (FormaPagamento.carteiraFornecedor, padrão "Carteira do fornecedor") e não
 * gera conta a pagar; o valor fica em Compra.carteiraValor e soma no saldo em carteira do fornecedor. Quando ele
 * negocia com o financeiro do fornecedor, marca as compras e "Junta e parcela": vira um acordo (CarteiraFechamento)
 * com N parcelas sem juros nas contas a pagar (Lancamento origemTipo CARTEIRA). Sem prazo até o acordo, o valor em
 * carteira aparece no fluxo de caixa num total à parte, fora do saldo previsto por dia.
 *
 * Crédito com fornecedor (maquininha da Route 66): uma conta bancária com fornecedorId. O recebimento com a
 * maquininha cai nela já sem a taxa; a compra paga com a forma ligada a essa conta sai dela na hora (abate o saldo)
 * e não vai para a carteira. Essa conta fica fora do fluxo de caixa (não é dinheiro em banco).
 */

export class CarteiraError extends Error {}

const D = (v: number) => new Prisma.Decimal(v.toFixed(2));
const r2 = (v: number) => Math.round(v * 100) / 100;
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const nomeDe = (p: { nome: string; fantasia: string | null }) => p.fantasia || p.nome;

/** Saldo de uma conta (saldo inicial + o que foi baixado nela). */
export async function saldoDaConta(tx: Tx | typeof prisma, contaId: string) {
  const [r] = await tx.$queryRaw<{ saldo: number }[]>`
    SELECT (c."saldoInicial" + COALESCE((SELECT SUM(CASE WHEN l.tipo = 'RECEBER' THEN l."valorPago" ELSE -l."valorPago" END)
                                            FROM "Lancamento" l WHERE l."contaBancariaId" = c.id AND l."pagoEm" IS NOT NULL), 0))::float saldo
      FROM "ContaBancaria" c WHERE c.id = ${contaId}`;
  return r ? r2(r.saldo) : 0;
}

type CompraFin = { id: string; numero: number; data: Date; total: Prisma.Decimal; tipo: string; fornecedorId: string; empresaId: string | null; centroCusto: string | null; formaPagamentoId: string | null };
type ParcelaFin = { numero: number; vencimento: Date; valor: Prisma.Decimal; formaPagamentoId: string | null };

/**
 * Lança o financeiro da compra (chamado por lancarPagar), parcela a parcela: forma de carteira → soma na carteira
 * do fornecedor; forma ligada ao crédito com o fornecedor → sai do crédito na hora; as demais → contas a pagar.
 */
export async function lancarFinanceiroCompra(tx: Tx, c: CompraFin, parcelas: ParcelaFin[]) {
  await garantirPadroes(tx);
  const centro = await centroPorNome(tx, c.centroCusto);
  const cat = await categoria(tx, c.tipo === "SERVICO" ? "Serviços de terceiros" : "Compra de mercadorias (estoque)", "PAGAR");
  const formaIds = [...new Set(parcelas.map((p) => p.formaPagamentoId ?? c.formaPagamentoId).filter((x): x is string => !!x))];
  const formas = formaIds.length ? await tx.formaPagamento.findMany({ where: { id: { in: formaIds } }, select: { id: true, nome: true, contaBancariaId: true, carteiraFornecedor: true } }) : [];
  const contas = await tx.contaBancaria.findMany({ where: { id: { in: formas.map((f) => f.contaBancariaId).filter((x): x is string => !!x) } }, select: { id: true, nome: true, fornecedorId: true } });
  const formaDe = (id: string | null) => formas.find((x) => x.id === id);
  const creditoDa = (formaId: string | null) => {
    const f = formaDe(formaId);
    const conta = f?.contaBancariaId ? contas.find((x) => x.id === f.contaBancariaId) : null;
    return conta?.fornecedorId ? conta : null;
  };

  let emCarteira = 0;
  const usoCredito = new Map<string, number>();
  for (const p of parcelas) {
    const formaId = p.formaPagamentoId ?? c.formaPagamentoId;
    const base = {
      tipo: "PAGAR" as const, descricao: parcelas.length > 1 ? `Compra de nº ${c.numero} (${p.numero}/${parcelas.length})` : `Compra de nº ${c.numero}`,
      pessoaId: c.fornecedorId, categoriaId: cat.id, formaPagamentoId: formaId, valor: p.valor, competencia: c.data,
      parcela: p.numero, totalParcelas: parcelas.length, origemTipo: "COMPRA" as const, origemId: c.id, centroCustoId: centro, empresaId: c.empresaId,
    };
    const credito = creditoDa(formaId);
    if (formaDe(formaId)?.carteiraFornecedor) emCarteira += Number(p.valor);
    else if (credito) {
      if (credito.fornecedorId !== c.fornecedorId) throw new CarteiraError(`"${credito.nome}" é crédito com outro fornecedor: só abate compras dele`);
      usoCredito.set(credito.id, (usoCredito.get(credito.id) ?? 0) + Number(p.valor));
      // abate o crédito na data da compra: já entra paga, saindo da conta de crédito
      await tx.lancamento.create({ data: { ...base, vencimento: c.data, contaBancariaId: credito.id, pagoEm: c.data, valorPago: p.valor } });
    } else await tx.lancamento.create({ data: { ...base, vencimento: p.vencimento } });
  }
  for (const [contaId, usado] of usoCredito) {
    const saldo = await saldoDaConta(tx, contaId);
    if (saldo < -0.004) {
      const conta = contas.find((x) => x.id === contaId)!;
      throw new CarteiraError(`O crédito "${conta.nome}" não cobre esta compra: faltam ${brl(-saldo)} (usado ${brl(usado)}). Pague o restante com outra forma em outra parcela.`);
    }
  }
  if (emCarteira > 0) await tx.compra.update({ where: { id: c.id }, data: { carteiraValor: D(emCarteira) } });
}

/**
 * Desfaz o financeiro da compra (cancelar, excluir, refazer as parcelas). O que abateu o crédito do fornecedor é
 * devolvido ao crédito; o que estava em carteira sai dela. Compra que já entrou num acordo não deixa mexer.
 */
export async function desfazerFinanceiroCompra(tx: Tx, compraId: string, forcar = false) {
  const c = await tx.compra.findUniqueOrThrow({ where: { id: compraId }, select: { carteiraValor: true, carteiraFechamento: { select: { data: true, fornecedor: { select: { nome: true, fantasia: true } } } } } });
  if (c.carteiraFechamento)
    throw new CarteiraError(`Esta compra já entrou no parcelamento da carteira ${nomeDe(c.carteiraFechamento.fornecedor)} de ${c.carteiraFechamento.data.toLocaleDateString("pt-BR", { timeZone: "UTC" })}: desfaça o parcelamento antes (Financeiro › Carteira de fornecedores)`);
  if (c.carteiraValor !== null) await tx.compra.update({ where: { id: compraId }, data: { carteiraValor: null } });
  await tx.lancamento.deleteMany({ where: { origemTipo: "COMPRA", origemId: compraId, transacaoId: null, contaBancaria: { fornecedorId: { not: null } } } });
  await cancelarRecebimentos(tx, "COMPRA", compraId, forcar);
}

/** A compra tem financeiro lançado (contas a pagar ou valor em carteira)? */
export async function compraTemFinanceiro(tx: Tx, compraId: string) {
  const c = await tx.compra.findUniqueOrThrow({ where: { id: compraId }, select: { carteiraValor: true } });
  return c.carteiraValor !== null || (await tx.lancamento.count({ where: { origemTipo: "COMPRA", origemId: compraId } })) > 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Tela da carteira

export type CarteiraFornecedor = {
  fornecedorId: string; fornecedor: string; total: number;
  compras: { id: string; numero: number; data: Date; valor: number; nfe: string | null }[];
};

/** Saldo em carteira (compras ainda sem acordo), por fornecedor, do maior para o menor. */
export async function carteiraEmAberto(): Promise<CarteiraFornecedor[]> {
  const compras = await prisma.compra.findMany({
    where: { carteiraValor: { not: null }, carteiraFechamentoId: null },
    select: { id: true, numero: true, data: true, carteiraValor: true, numeroNfe: true, fornecedorId: true, fornecedor: { select: { nome: true, fantasia: true } } },
    orderBy: [{ data: "asc" }, { numero: "asc" }],
  });
  const grupos = new Map<string, CarteiraFornecedor>();
  for (const c of compras) {
    let g = grupos.get(c.fornecedorId);
    if (!g) grupos.set(c.fornecedorId, (g = { fornecedorId: c.fornecedorId, fornecedor: nomeDe(c.fornecedor), total: 0, compras: [] }));
    g.total = r2(g.total + Number(c.carteiraValor));
    g.compras.push({ id: c.id, numero: c.numero, data: c.data, valor: Number(c.carteiraValor), nfe: c.numeroNfe });
  }
  return [...grupos.values()].sort((a, b) => b.total - a.total);
}

/** Total em carteira ainda sem acordo (para o fluxo de caixa: valor a pagar sem data). */
export async function totalEmCarteira() {
  const r = await prisma.compra.aggregate({ where: { carteiraValor: { not: null }, carteiraFechamentoId: null }, _sum: { carteiraValor: true } });
  return r2(Number(r._sum.carteiraValor ?? 0));
}

/** Parcelamentos já feitos (mais novos primeiro), com as parcelas. */
export async function fechamentosCarteira(limite = 30) {
  const fs = await prisma.carteiraFechamento.findMany({
    orderBy: [{ data: "desc" }, { createdAt: "desc" }], take: limite,
    include: { fornecedor: { select: { nome: true, fantasia: true } }, compras: { select: { id: true, numero: true }, orderBy: { numero: "asc" } } },
  });
  const lancs = fs.length ? await prisma.lancamento.findMany({ where: { origemTipo: "CARTEIRA", origemId: { in: fs.map((f) => f.id) } }, orderBy: [{ vencimento: "asc" }, { parcela: "asc" }], select: { id: true, origemId: true, parcela: true, vencimento: true, valor: true, pagoEm: true } }) : [];
  return fs.map((f) => ({ ...f, fornecedorNome: nomeDe(f.fornecedor), total: Number(f.total), lancamentos: lancs.filter((l) => l.origemId === f.id) }));
}

type Usuario = { id: string; nome: string };

/**
 * Junta as compras em carteira escolhidas do fornecedor (todas, se nenhuma for marcada) e divide em `parcelas`
 * contas a pagar mensais, sem juros, a partir de `primeiroVencimento`.
 */
export async function parcelarCarteira(args: { fornecedorId: string; compraIds?: string[]; parcelas: number; primeiroVencimento: Date; formaPagamentoId?: string | null }, u: Usuario) {
  const n = Math.trunc(args.parcelas);
  if (!(n >= 1 && n <= 36)) throw new CarteiraError("Informe de 1 a 36 parcelas");
  return prisma.$transaction(async (tx) => {
    const ids = args.compraIds?.filter(Boolean) ?? [];
    const compras = await tx.compra.findMany({
      where: { fornecedorId: args.fornecedorId, carteiraValor: { not: null }, carteiraFechamentoId: null, ...(ids.length ? { id: { in: ids } } : {}) },
      select: { id: true, numero: true, carteiraValor: true, empresaId: true, tipo: true, centroCusto: true, fornecedor: { select: { nome: true, fantasia: true } } },
      orderBy: { numero: "asc" },
    });
    if (!compras.length) throw new CarteiraError("Nenhuma compra em carteira deste fornecedor (atualize a tela)");
    if (ids.length && compras.length !== ids.length) throw new CarteiraError("Alguma compra marcada não está mais na carteira: atualize a tela");
    for (const c of compras) await tx.$queryRaw`SELECT id FROM "Compra" WHERE id = ${c.id} FOR NO KEY UPDATE`;
    await garantirPadroes(tx);
    const total = r2(compras.reduce((s, c) => s + Number(c.carteiraValor), 0));
    const nome = nomeDe(compras[0].fornecedor);
    const cat = await categoria(tx, compras.every((c) => c.tipo === "SERVICO") ? "Serviços de terceiros" : "Compra de mercadorias (estoque)", "PAGAR");
    const centros = [...new Set(compras.map((c) => c.centroCusto?.trim() || ""))];
    const centroCustoId = centros.length === 1 ? await centroPorNome(tx, centros[0]) : null;
    const hoje = diaSP();
    const f = await tx.carteiraFechamento.create({ data: { empresaId: compras[0].empresaId, fornecedorId: args.fornecedorId, data: hoje, total: D(total), parcelas: n, usuarioNome: u.nome } });
    await tx.compra.updateMany({ where: { id: { in: compras.map((c) => c.id) } }, data: { carteiraFechamentoId: f.id } });
    const valores = dividirParcelas(total, n);
    const obs = `Carteira ${nome}: compras nº ${compras.map((c) => c.numero).join(", ")}. Parcelada por ${u.nome}.`;
    for (let i = 0; i < n; i++)
      await tx.lancamento.create({
        data: {
          tipo: "PAGAR", descricao: `Carteira ${nome}${n > 1 ? ` (${i + 1}/${n})` : ""}`, pessoaId: args.fornecedorId, empresaId: compras[0].empresaId,
          categoriaId: cat.id, formaPagamentoId: args.formaPagamentoId || null, centroCustoId, valor: D(valores[i]), vencimento: somarMeses(args.primeiroVencimento, i),
          competencia: hoje, parcela: i + 1, totalParcelas: n, origemTipo: "CARTEIRA", origemId: f.id, observacao: obs.slice(0, 2000),
        },
      });
    return { fechamento: f, total, quantidade: compras.length };
  }, { timeout: 30000 });
}

/** Desfaz o parcelamento: as parcelas saem e as compras voltam para a carteira. */
export async function desfazerFechamento(id: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CarteiraFechamento" WHERE id = ${id} FOR UPDATE`;
    const f = await tx.carteiraFechamento.findUnique({ where: { id } });
    if (!f) throw new CarteiraError("Parcelamento não encontrado");
    const lancs = await tx.lancamento.findMany({ where: { origemTipo: "CARTEIRA", origemId: id }, include: { boletos: { select: { situacao: true } } } });
    const b: string[] = [];
    for (const l of lancs) {
      if (l.pagoEm) b.push(`"${l.descricao}" já foi paga: estorne antes`);
      else if (l.transacaoId) b.push(`"${l.descricao}" está conciliada com o extrato`);
      else if (l.boletos.some((x) => BOLETOS_ATIVOS.includes(x.situacao))) b.push(`"${l.descricao}" tem boleto ativo`);
    }
    if (b.length) throw new CarteiraError(`Não dá para desfazer: ${b.join(". ")}`);
    await tx.lancamento.deleteMany({ where: { origemTipo: "CARTEIRA", origemId: id } });
    await tx.compra.updateMany({ where: { carteiraFechamentoId: id }, data: { carteiraFechamentoId: null } });
    await tx.carteiraFechamento.delete({ where: { id } });
    return { parcelas: lancs.length };
  }, { timeout: 30000 });
}

/** Contas do fornecedor trazidas do Gestão Click sem a compra ligada ("Compra de nº 1022"): liga pela descrição. */
async function ligarContasSoltas(fornecedorId: string) {
  const soltas = await prisma.lancamento.findMany({ where: { pessoaId: fornecedorId, tipo: "PAGAR", pagoEm: null, origemId: null }, select: { id: true, descricao: true, origemTipo: true, origemId: true } });
  if (!soltas.length) return;
  for (const [id, o] of await origemPelaDescricao(soltas)) if (o.origemTipo === "COMPRA") await prisma.lancamento.update({ where: { id }, data: o });
}

/**
 * Compras já lançadas com contas a pagar soltas (ou trazidas do Gestão Click), do fornecedor e no período: as contas
 * em aberto dessas compras saem e o valor vai para a carteira. Pula compra com parte paga, conciliada ou com boleto.
 */
export async function passarParaCarteira(fornecedorId: string, de: Date, ate: Date) {
  if (!fornecedorId) throw new CarteiraError("Escolha o fornecedor");
  if (ate < de) throw new CarteiraError("Período inválido");
  await ligarContasSoltas(fornecedorId);
  return prisma.$transaction(async (tx) => {
    const compras = await tx.compra.findMany({ where: { fornecedorId, carteiraValor: null, carteiraFechamentoId: null, data: { gte: de, lte: ate } }, select: { id: true, numero: true } });
    let passadas = 0, valor = 0;
    const puladas: number[] = [];
    for (const c of compras) {
      const ls = await tx.lancamento.findMany({ where: { origemTipo: "COMPRA", origemId: c.id, tipo: "PAGAR" }, include: { boletos: { select: { situacao: true } }, contaBancaria: { select: { fornecedorId: true } } } });
      const abertas = ls.filter((l) => !l.pagoEm);
      if (!abertas.length) continue;
      if (abertas.some((l) => l.transacaoId || l.boletos.some((x) => BOLETOS_ATIVOS.includes(x.situacao)))) { puladas.push(c.numero); continue; }
      // parte já paga (fora o crédito do fornecedor): não mexe, para não sumir com um pagamento
      if (ls.some((l) => l.pagoEm && !l.contaBancaria?.fornecedorId)) { puladas.push(c.numero); continue; }
      const soma = r2(abertas.reduce((s, l) => s + Number(l.valor), 0));
      await tx.lancamento.deleteMany({ where: { id: { in: abertas.map((l) => l.id) } } });
      await tx.compra.update({ where: { id: c.id }, data: { carteiraValor: D(soma) } });
      passadas++; valor = r2(valor + soma);
    }
    return { passadas, valor, puladas };
  }, { timeout: 60000 });
}

/** A forma padrão de carteira desta empresa (cria se faltar) e as formas marcadas como carteira. */
export async function formasDeCarteira() {
  await prisma.$transaction((tx) => garantirPadroes(tx));
  return prisma.formaPagamento.findMany({ where: { carteiraFornecedor: true }, select: { id: true, nome: true, ativa: true }, orderBy: { nome: "asc" } });
}

// ---------------------------------------------------------------------------------------------------------------
// Crédito com fornecedor (maquininha)

/**
 * Cria (ou completa) o crédito com o fornecedor da maquininha: a conta "Crédito <fornecedor>" e as formas
 * "Maquininha <fornecedor> crédito/débito" (recebimento, com a tabela de taxas) e "Crédito <fornecedor>"
 * (para pagar compras dele abatendo o saldo). A tabela padrão é a da Route 66; dá para editar em Formas de pagamento.
 */
export async function criarCreditoFornecedor(fornecedorId: string) {
  return prisma.$transaction(async (tx) => {
    const p = await tx.pessoa.findUnique({ where: { id: fornecedorId }, select: { nome: true, fantasia: true } });
    if (!p) throw new CarteiraError("Fornecedor não encontrado");
    const nome = nomeDe(p).trim().slice(0, 40);
    let conta = await tx.contaBancaria.findFirst({ where: { fornecedorId } });
    if (!conta) {
      const nomeConta = `Crédito ${nome}`;
      const mesmoNome = await tx.contaBancaria.findFirst({ where: { nome: nomeConta } });
      if (mesmoNome) conta = await tx.contaBancaria.update({ where: { id: mesmoNome.id }, data: { fornecedorId } });
      else conta = await tx.contaBancaria.create({ data: { nome: nomeConta, banco: "Crédito com fornecedor", fornecedorId } });
    }
    const formas = [
      { nome: `Maquininha ${nome} crédito`, tPag: "03", taxas: TAXAS_ROUTE66 },
      { nome: `Maquininha ${nome} débito`, tPag: "04", taxas: TAXAS_ROUTE66 },
      { nome: `Crédito ${nome}`, tPag: "99", taxas: {} },
    ];
    const criadas: string[] = [];
    for (const f of formas) {
      if (await tx.formaPagamento.findFirst({ where: { nome: f.nome } })) continue;
      await tx.formaPagamento.create({ data: { nome: f.nome, tPag: f.tPag, diasPrazo: 0, contaBancariaId: conta.id, taxas: f.taxas as unknown as Prisma.InputJsonValue } });
      criadas.push(f.nome);
    }
    return { conta: conta.nome, criadas };
  });
}

/** Contas de crédito com fornecedores (maquininha) e o saldo de cada uma. */
export async function creditosFornecedores() {
  const contas = await prisma.contaBancaria.findMany({ where: { fornecedorId: { not: null } }, include: { fornecedor: { select: { nome: true, fantasia: true } } }, orderBy: { nome: "asc" } });
  return Promise.all(contas.map(async (c) => ({ id: c.id, nome: c.nome, fornecedorId: c.fornecedorId!, fornecedor: c.fornecedor ? nomeDe(c.fornecedor) : "", ativa: c.ativa, saldo: await saldoDaConta(prisma, c.id) })));
}
