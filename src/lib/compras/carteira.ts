import { Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import { ATIVOS as BOLETOS_ATIVOS } from "@/lib/financeiro/boletos";
import { cancelarRecebimentos, dividirParcelas, somarMeses } from "@/lib/financeiro/lancamentos";
import { categoria, garantirPadroes } from "@/lib/financeiro/padroes";
import { centroPorNome } from "@/lib/financeiro/plano";
import { TAXAS_ROUTE66 } from "@/lib/financeiro/taxasCartao";
import { origemPelaDescricao } from "@/lib/financeiro/origem";
import { rotuloMesCurto, somarDias } from "@/lib/datas";

/**
 * Carteira de fornecedores (ex.: Passalacqua Tech, Route 66): o fornecedor junta tudo o que foi comprado no mês
 * (dia 1 ao último dia) e cobra num só financeiro parcelado, sem juros, em 2, 3… até 10 vezes (varia a cada mês).
 *
 *  - FornecedorCarteira (por empresa) diz quem faz carteira e o padrão da previsão (nº de parcelas e quando vence a 1ª).
 *  - A compra desse fornecedor não gera contas a pagar soltas: o valor fica em Compra.carteiraValor ("em carteira").
 *  - O fluxo de caixa mostra a previsão já parcelada (previsaoCarteira), até o fechamento.
 *  - Fechar a carteira do mês junta as compras e cria as parcelas de verdade (Lancamento origemTipo CARTEIRA).
 *
 * Crédito com fornecedor (maquininha da Route 66): uma conta bancária com fornecedorId. O recebimento com a
 * maquininha cai nela já sem a taxa; a compra paga com a forma ligada a essa conta sai dela na hora (abate o saldo)
 * e não vai para a carteira. Essa conta fica fora do fluxo de caixa (não é dinheiro em banco).
 */

export class CarteiraError extends Error {}

const D = (v: number) => new Prisma.Decimal(v.toFixed(2));
const r2 = (v: number) => Math.round(v * 100) / 100;

/** "AAAA-MM" do dia (coluna @db.Date). */
export const chaveMes = (d: Date) => d.toISOString().slice(0, 7);
export const inicioMes = (chave: string) => new Date(`${chave}-01T00:00:00Z`);
export const fimMes = (chave: string) => { const i = inicioMes(chave); return new Date(Date.UTC(i.getUTCFullYear(), i.getUTCMonth() + 1, 0)); };
/** Vencimento da 1ª parcela pelo padrão do fornecedor: N dias depois do último dia do mês. */
export const primeiroVencimentoPadrao = (chave: string, diasPrimeira: number) => somarDias(fimMes(chave), diasPrimeira);

export const PADRAO = { parcelas: 10, diasPrimeira: 30 };

/** Carteira do fornecedor nesta empresa (só se estiver ligada). */
export async function carteiraDoFornecedor(tx: Tx | typeof prisma, fornecedorId: string) {
  return tx.fornecedorCarteira.findFirst({ where: { fornecedorId, ativa: true } });
}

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
 * Lança o financeiro da compra (chamado por lancarPagar): parcela paga com crédito do fornecedor sai da conta de
 * crédito na hora; com fornecedor que faz carteira, o resto fica "em carteira"; sem carteira, contas a pagar normais.
 */
export async function lancarFinanceiroCompra(tx: Tx, c: CompraFin, parcelas: ParcelaFin[]) {
  await garantirPadroes(tx);
  const centro = await centroPorNome(tx, c.centroCusto);
  const cat = await categoria(tx, c.tipo === "SERVICO" ? "Serviços de terceiros" : "Compra de mercadorias (estoque)", "PAGAR");
  const cart = await carteiraDoFornecedor(tx, c.fornecedorId);
  const formaIds = [...new Set(parcelas.map((p) => p.formaPagamentoId ?? c.formaPagamentoId).filter((x): x is string => !!x))];
  const formas = formaIds.length ? await tx.formaPagamento.findMany({ where: { id: { in: formaIds } }, select: { id: true, nome: true, contaBancariaId: true } }) : [];
  const contas = await tx.contaBancaria.findMany({ where: { id: { in: formas.map((f) => f.contaBancariaId).filter((x): x is string => !!x) } }, select: { id: true, nome: true, fornecedorId: true } });
  const creditoDa = (formaId: string | null) => {
    const f = formas.find((x) => x.id === formaId);
    const conta = f?.contaBancariaId ? contas.find((x) => x.id === f.contaBancariaId) : null;
    return conta?.fornecedorId ? conta : null;
  };

  let emCarteira = 0;
  const usoCredito = new Map<string, number>();
  for (const p of parcelas) {
    const formaId = p.formaPagamentoId ?? c.formaPagamentoId;
    const credito = creditoDa(formaId);
    const base = {
      tipo: "PAGAR" as const, descricao: parcelas.length > 1 ? `Compra de nº ${c.numero} (${p.numero}/${parcelas.length})` : `Compra de nº ${c.numero}`,
      pessoaId: c.fornecedorId, categoriaId: cat.id, formaPagamentoId: formaId, valor: p.valor, competencia: c.data,
      parcela: p.numero, totalParcelas: parcelas.length, origemTipo: "COMPRA" as const, origemId: c.id, centroCustoId: centro, empresaId: c.empresaId,
    };
    if (credito) {
      if (credito.fornecedorId !== c.fornecedorId) throw new CarteiraError(`"${credito.nome}" é crédito com outro fornecedor: só abate compras dele`);
      usoCredito.set(credito.id, (usoCredito.get(credito.id) ?? 0) + Number(p.valor));
      // abate o crédito na data da compra: já entra paga, saindo da conta de crédito
      await tx.lancamento.create({ data: { ...base, vencimento: c.data, contaBancariaId: credito.id, pagoEm: c.data, valorPago: p.valor } });
    } else if (cart) emCarteira += Number(p.valor);
    else await tx.lancamento.create({ data: { ...base, vencimento: p.vencimento } });
  }
  for (const [contaId, usado] of usoCredito) {
    const saldo = await saldoDaConta(tx, contaId);
    if (saldo < -0.004) {
      const conta = contas.find((x) => x.id === contaId)!;
      throw new CarteiraError(`O crédito "${conta.nome}" não cobre esta compra: faltam ${(-saldo).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} (usado ${usado.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}). Pague o restante com outra forma em outra parcela.`);
    }
  }
  if (emCarteira > 0) await tx.compra.update({ where: { id: c.id }, data: { carteiraValor: D(emCarteira) } });
}

/**
 * Desfaz o financeiro da compra (cancelar, excluir, refazer as parcelas). O que abateu o crédito do fornecedor é
 * devolvido ao crédito; o que estava em carteira sai dela. Compra já fechada na carteira não deixa mexer.
 */
export async function desfazerFinanceiroCompra(tx: Tx, compraId: string, forcar = false) {
  const c = await tx.compra.findUniqueOrThrow({ where: { id: compraId }, select: { carteiraValor: true, carteiraFechamento: { select: { mes: true, fornecedor: { select: { nome: true, fantasia: true } } } } } });
  if (c.carteiraFechamento)
    throw new CarteiraError(`Esta compra já entrou no fechamento da carteira de ${rotuloMesCurto(chaveMes(c.carteiraFechamento.mes))} (${c.carteiraFechamento.fornecedor.fantasia || c.carteiraFechamento.fornecedor.nome}): desfaça o fechamento antes (Financeiro › Carteira de fornecedores)`);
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

export type GrupoCarteira = {
  fornecedorId: string; fornecedor: string; mes: string; total: number;
  compras: { id: string; numero: number; data: Date; valor: number; nfe: string | null }[];
  parcelas: number; primeiroVencimento: Date;
};

const nomeDe = (p: { nome: string; fantasia: string | null }) => p.fantasia || p.nome;

/** Compras em carteira ainda sem fechamento, por fornecedor e mês. */
export async function carteiraEmAberto(): Promise<GrupoCarteira[]> {
  const compras = await prisma.compra.findMany({
    where: { carteiraValor: { not: null }, carteiraFechamentoId: null },
    select: { id: true, numero: true, data: true, carteiraValor: true, numeroNfe: true, fornecedorId: true, fornecedor: { select: { nome: true, fantasia: true } } },
    orderBy: [{ data: "asc" }, { numero: "asc" }],
  });
  const configs = await prisma.fornecedorCarteira.findMany({ where: { fornecedorId: { in: [...new Set(compras.map((c) => c.fornecedorId))] } } });
  const grupos = new Map<string, GrupoCarteira>();
  for (const c of compras) {
    const mes = chaveMes(c.data), k = `${c.fornecedorId}:${mes}`;
    let g = grupos.get(k);
    if (!g) {
      const cfg = configs.find((x) => x.fornecedorId === c.fornecedorId) ?? PADRAO;
      g = { fornecedorId: c.fornecedorId, fornecedor: nomeDe(c.fornecedor), mes, total: 0, compras: [], parcelas: cfg.parcelas, primeiroVencimento: primeiroVencimentoPadrao(mes, cfg.diasPrimeira) };
      grupos.set(k, g);
    }
    g.total = r2(g.total + Number(c.carteiraValor));
    g.compras.push({ id: c.id, numero: c.numero, data: c.data, valor: Number(c.carteiraValor), nfe: c.numeroNfe });
  }
  return [...grupos.values()].sort((a, b) => a.mes.localeCompare(b.mes) || a.fornecedor.localeCompare(b.fornecedor));
}

/** Previsão da carteira ainda não fechada, parcela a parcela (para o fluxo de caixa). */
export async function previsaoCarteira() {
  const grupos = await carteiraEmAberto();
  return grupos.flatMap((g) => dividirParcelas(g.total, g.parcelas).map((valor, i) => ({
    id: `previsao-carteira:${g.fornecedorId}:${g.mes}:${i + 1}`,
    data: somarMeses(g.primeiroVencimento, i), valor, fornecedor: g.fornecedor,
    descricao: `Carteira ${g.fornecedor} ${rotuloMesCurto(g.mes)} (${i + 1}/${g.parcelas}) · previsão`,
  })));
}

/** Fechamentos já feitos (mais novos primeiro), com as parcelas. */
export async function fechamentosCarteira(limite = 30) {
  const fs = await prisma.carteiraFechamento.findMany({
    orderBy: [{ mes: "desc" }, { createdAt: "desc" }], take: limite,
    include: { fornecedor: { select: { nome: true, fantasia: true } }, compras: { select: { id: true, numero: true }, orderBy: { numero: "asc" } } },
  });
  const lancs = fs.length ? await prisma.lancamento.findMany({ where: { origemTipo: "CARTEIRA", origemId: { in: fs.map((f) => f.id) } }, orderBy: [{ vencimento: "asc" }, { parcela: "asc" }], select: { id: true, origemId: true, parcela: true, vencimento: true, valor: true, pagoEm: true } }) : [];
  return fs.map((f) => ({ ...f, fornecedorNome: nomeDe(f.fornecedor), total: Number(f.total), lancamentos: lancs.filter((l) => l.origemId === f.id) }));
}

type Usuario = { id: string; nome: string };

/**
 * Fecha a carteira do fornecedor no mês: junta as compras em carteira e cria `parcelas` contas a pagar mensais,
 * sem juros, a partir de `primeiroVencimento`.
 */
export async function fecharCarteira(args: { fornecedorId: string; mes: string; parcelas: number; primeiroVencimento: Date; formaPagamentoId?: string | null }, u: Usuario) {
  if (!/^\d{4}-\d{2}$/.test(args.mes)) throw new CarteiraError("Mês inválido");
  const n = Math.trunc(args.parcelas);
  if (!(n >= 1 && n <= 24)) throw new CarteiraError("Informe de 1 a 24 parcelas");
  return prisma.$transaction(async (tx) => {
    const de = inicioMes(args.mes), ate = fimMes(args.mes);
    const compras = await tx.compra.findMany({
      where: { fornecedorId: args.fornecedorId, carteiraValor: { not: null }, carteiraFechamentoId: null, data: { gte: de, lte: ate } },
      select: { id: true, numero: true, carteiraValor: true, empresaId: true, tipo: true, centroCusto: true, fornecedor: { select: { nome: true, fantasia: true } } },
      orderBy: { numero: "asc" },
    });
    if (!compras.length) throw new CarteiraError("Nenhuma compra em carteira deste fornecedor no mês (atualize a tela)");
    for (const c of compras) await tx.$queryRaw`SELECT id FROM "Compra" WHERE id = ${c.id} FOR NO KEY UPDATE`;
    await garantirPadroes(tx);
    const total = r2(compras.reduce((s, c) => s + Number(c.carteiraValor), 0));
    const nome = nomeDe(compras[0].fornecedor);
    const servicos = compras.every((c) => c.tipo === "SERVICO");
    const cat = await categoria(tx, servicos ? "Serviços de terceiros" : "Compra de mercadorias (estoque)", "PAGAR");
    const centros = [...new Set(compras.map((c) => c.centroCusto?.trim() || ""))];
    const centroCustoId = centros.length === 1 ? await centroPorNome(tx, centros[0]) : null;
    const f = await tx.carteiraFechamento.create({ data: { empresaId: compras[0].empresaId, fornecedorId: args.fornecedorId, mes: de, total: D(total), parcelas: n, usuarioNome: u.nome } });
    await tx.compra.updateMany({ where: { id: { in: compras.map((c) => c.id) } }, data: { carteiraFechamentoId: f.id } });
    const valores = dividirParcelas(total, n);
    const obs = `Carteira de ${rotuloMesCurto(args.mes)}: compras nº ${compras.map((c) => c.numero).join(", ")}. Fechada por ${u.nome}.`;
    for (let i = 0; i < n; i++)
      await tx.lancamento.create({
        data: {
          tipo: "PAGAR", descricao: `Carteira ${nome} ${rotuloMesCurto(args.mes)}${n > 1 ? ` (${i + 1}/${n})` : ""}`, pessoaId: args.fornecedorId, empresaId: compras[0].empresaId,
          categoriaId: cat.id, formaPagamentoId: args.formaPagamentoId || null, centroCustoId, valor: D(valores[i]), vencimento: somarMeses(args.primeiroVencimento, i),
          competencia: de, parcela: i + 1, totalParcelas: n, origemTipo: "CARTEIRA", origemId: f.id, observacao: obs.slice(0, 2000),
        },
      });
    return { fechamento: f, total, quantidade: compras.length };
  }, { timeout: 30000 });
}

/** Desfaz o fechamento: as parcelas saem e as compras voltam para a carteira em aberto. */
export async function desfazerFechamento(id: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CarteiraFechamento" WHERE id = ${id} FOR UPDATE`;
    const f = await tx.carteiraFechamento.findUnique({ where: { id } });
    if (!f) throw new CarteiraError("Fechamento não encontrado");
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

/**
 * Compras já lançadas antes de o fornecedor ter carteira (ou trazidas do Gestão Click): as contas a pagar em aberto
 * dessas compras saem e o valor delas vai para a carteira do mês da compra. Pula compra com conta paga, conciliada
 * ou com boleto, e contas sem a compra ligada.
 */
export async function passarParaCarteira(fornecedorId: string, mes: string) {
  if (!/^\d{4}-\d{2}$/.test(mes)) throw new CarteiraError("Mês inválido");
  await ligarContasSoltas(fornecedorId);
  return prisma.$transaction(async (tx) => {
    const compras = await tx.compra.findMany({
      where: { fornecedorId, carteiraValor: null, carteiraFechamentoId: null, data: { gte: inicioMes(mes), lte: fimMes(mes) } },
      select: { id: true, numero: true },
    });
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

/** Contas do fornecedor trazidas do Gestão Click sem a compra ligada ("Compra de nº 1022"): liga pela descrição. */
async function ligarContasSoltas(fornecedorId: string) {
  const soltas = await prisma.lancamento.findMany({ where: { pessoaId: fornecedorId, tipo: "PAGAR", pagoEm: null, origemId: null }, select: { id: true, descricao: true, origemTipo: true, origemId: true } });
  if (!soltas.length) return;
  for (const [id, o] of await origemPelaDescricao(soltas)) if (o.origemTipo === "COMPRA") await prisma.lancamento.update({ where: { id }, data: o });
}

/** Compras do mês deste fornecedor com contas a pagar em aberto (o que "Passar para a carteira" vai mover). */
export async function candidatasCarteira(fornecedorId: string, mes: string) {
  const compras = await prisma.compra.findMany({ where: { fornecedorId, carteiraValor: null, carteiraFechamentoId: null, data: { gte: inicioMes(mes), lte: fimMes(mes) } }, select: { id: true } });
  if (!compras.length) return { quantidade: 0, valor: 0 };
  const [r] = await prisma.$queryRaw<{ n: number; v: number }[]>`
    SELECT COUNT(DISTINCT l."origemId")::int n, COALESCE(SUM(l.valor), 0)::float v FROM "Lancamento" l
     WHERE l."origemTipo" = 'COMPRA' AND l."pagoEm" IS NULL AND l."origemId" IN (${Prisma.join(compras.map((c) => c.id))})`;
  return { quantidade: r.n, valor: r2(r.v) };
}

// ---------------------------------------------------------------------------------------------------------------
// Cadastro

export async function salvarCarteiraFornecedor(d: { fornecedorId: string; parcelas: number; diasPrimeira: number; ativa: boolean }) {
  if (!d.fornecedorId) throw new CarteiraError("Escolha o fornecedor");
  const parcelas = Math.trunc(d.parcelas), diasPrimeira = Math.trunc(d.diasPrimeira);
  if (!(parcelas >= 1 && parcelas <= 24)) throw new CarteiraError("Parcelas: de 1 a 24");
  if (!(diasPrimeira >= 0 && diasPrimeira <= 120)) throw new CarteiraError("1ª parcela: de 0 a 120 dias depois do fim do mês");
  const p = await prisma.pessoa.findUnique({ where: { id: d.fornecedorId }, select: { id: true } });
  if (!p) throw new CarteiraError("Fornecedor não encontrado");
  const atual = await prisma.fornecedorCarteira.findFirst({ where: { fornecedorId: d.fornecedorId } });
  if (atual) return prisma.fornecedorCarteira.update({ where: { id: atual.id }, data: { parcelas, diasPrimeira, ativa: d.ativa } });
  return prisma.fornecedorCarteira.create({ data: { fornecedorId: d.fornecedorId, parcelas, diasPrimeira, ativa: d.ativa } });
}

/**
 * Cria (ou completa) o crédito com o fornecedor da maquininha: a conta "Crédito <fornecedor>" e as formas
 * "Maquininha <fornecedor> crédito/débito" (recebimento, com a tabela de taxas) e "Crédito <fornecedor>"
 * (para pagar compras dele abatendo o saldo). A tabela padrão é a da Route 66; dá para editar em Formas de pagamento.
 */
export async function criarCreditoFornecedor(fornecedorId: string) {
  return prisma.$transaction(async (tx) => {
    const p = await tx.pessoa.findUnique({ where: { id: fornecedorId }, select: { nome: true, fantasia: true } });
    if (!p) throw new CarteiraError("Fornecedor não encontrado");
    const nome = (p.fantasia || p.nome).trim().slice(0, 40);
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
      const ja = await tx.formaPagamento.findFirst({ where: { nome: f.nome } });
      if (ja) continue;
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

