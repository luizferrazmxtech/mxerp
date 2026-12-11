import { Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import { cancelarRecebimentos } from "@/lib/financeiro/lancamentos";
import { ATIVOS as BOLETOS_ATIVOS } from "@/lib/financeiro/boletos";
import { cartao } from "@/lib/financeiro/taxasCartao";
import { parseDia } from "@/lib/datas";
import { gerarParcelas, lerNumero } from "@/lib/orcamentos/tipos";
import { parteConclusao, reajustarValores, valoresEtapa, type ParteOs } from "@/lib/os/faturamento";
import { lancarContas, OsError, temContasConclusao, travar } from "@/lib/os/ordens";

/**
 * Faturamento por etapas da OS (pedido do Luiz, 11/12/2026). Caso real: obra com mão de obra fixa de R$ 8.400 cobrada
 * em 4x antes da conclusão, e automação/rede faturadas depois. Cada item da OS leva o número da etapa; "Faturar etapa"
 * gera as contas a receber (e os boletos) só dos itens dela, escolhendo a empresa que fatura os serviços (MXTECH ou
 * VFX). A NFS-e/NF-e da etapa sai só com os itens dela. A conclusão da OS fatura o resto (total − etapas faturadas).
 * Item de etapa faturada fica travado no formulário até desfazer o faturamento da etapa.
 */

type Usuario = { id: string; nome: string };
const D = (v: number) => new Prisma.Decimal(v.toFixed(2));
const r2 = (v: number) => Math.round(v * 100) / 100;

export type EtapaResumo = ParteOs & {
  numero: number; nome: string | null; faturada: boolean; faturadaEm: Date | null; usuarioNome: string | null; empresaServicosId: string | null;
  produtos: number; servicos: number; contas: number; recebidas: number;
};

/** Etapas da OS (as marcadas nos itens e as já faturadas) e o que fica para a conclusão. */
export async function resumoEtapas(osId: string, tx: Tx | typeof prisma = prisma) {
  const o = await tx.ordemServico.findUniqueOrThrow({
    where: { id: osId },
    select: { desconto: true, total: true, produtos: { select: { subtotal: true, etapa: true } }, servicos: { select: { subtotal: true, etapa: true } }, etapas: { orderBy: { numero: "asc" } } },
  });
  const contas = await tx.lancamento.findMany({ where: { origemTipo: "OS", origemId: osId, osEtapa: { not: null } }, select: { osEtapa: true, pagoEm: true } });
  const nums = [...new Set([...o.produtos, ...o.servicos].map((i) => i.etapa).filter((x): x is number => x != null).concat(o.etapas.map((e) => e.numero)))].sort((a, b) => a - b);
  const etapas: EtapaResumo[] = nums.map((numero) => {
    const f = o.etapas.find((e) => e.numero === numero);
    const v = f ? { totalProdutos: Number(f.totalProdutos), totalServicos: Number(f.totalServicos), desconto: Number(f.desconto), total: Number(f.total) } : valoresEtapa(o, o.produtos, o.servicos, numero);
    const cs = contas.filter((c) => c.osEtapa === numero);
    return {
      ...v, numero, nome: f?.nome ?? null, faturada: !!f, faturadaEm: f?.faturadaEm ?? null, usuarioNome: f?.usuarioNome ?? null, empresaServicosId: f?.empresaServicosId ?? null,
      produtos: o.produtos.filter((i) => i.etapa === numero).length, servicos: o.servicos.filter((i) => i.etapa === numero).length,
      contas: cs.length, recebidas: cs.filter((c) => c.pagoEm).length,
    };
  });
  return { etapas, conclusao: parteConclusao(o, o.produtos, o.servicos, o.etapas), faturado: r2(o.etapas.reduce((s, e) => s + Number(e.total), 0)), total: Number(o.total) };
}

/** As parcelas da conclusão (as do formulário da OS) passam a somar o que falta faturar, na mesma proporção. */
async function reajustarParcelasOs(tx: Tx, osId: string) {
  const o = await tx.ordemServico.findUniqueOrThrow({ where: { id: osId }, include: { parcelas: { orderBy: { numero: "asc" } }, produtos: { select: { subtotal: true, etapa: true } }, servicos: { select: { subtotal: true, etapa: true } }, etapas: true } });
  const resta = parteConclusao(o, o.produtos, o.servicos, o.etapas).total;
  if (!(resta > 0)) { await tx.osParcela.deleteMany({ where: { osId } }); return; }
  if (!o.parcelas.length) {
    await tx.osParcela.create({ data: { osId, numero: 1, vencimento: o.saida ?? o.entrada, valor: D(resta), formaPagamentoId: o.formaPagamentoId } });
    return;
  }
  for (const p of reajustarValores(o.parcelas, resta)) await tx.osParcela.update({ where: { id: p.id }, data: { valor: D(p.valor) } });
}

export type DadosFaturarEtapa = {
  numero: number; nome?: string; empresaServicosId?: string | null; formaPagamentoId?: string | null;
  parcelas: number; primeiroVencimento: string; intervaloDias?: number; bandeira?: string; vezes?: string;
};

/** Fatura uma etapa: grava a etapa e lança as contas a receber dos itens dela (com os serviços pela empresa escolhida). */
export async function faturarEtapa(osId: string, d: DadosFaturarEtapa, u: Usuario) {
  return prisma.$transaction(async (tx) => {
    const o = await travar(tx, osId);
    if (["CANCELADA", "DEVOLVIDA_SEM_REPARO"].includes(o.situacao)) throw new OsError("OS cancelada ou devolvida não fatura etapas");
    if (!(d.numero > 0)) throw new OsError("Informe a etapa");
    if (await tx.osEtapa.findUnique({ where: { osId_numero: { osId, numero: d.numero } } })) throw new OsError(`A etapa ${d.numero} já foi faturada`);
    // a conclusão já lançou as contas com todos os itens que ainda não tinham etapa faturada: faturar agora cobraria duas vezes
    if (await temContasConclusao(tx, osId)) throw new OsError("A OS já lançou o financeiro da conclusão (com estes itens): volte a OS para uma situação que não lança o financeiro antes de faturar a etapa");
    const itens = await tx.ordemServico.findUniqueOrThrow({ where: { id: osId }, select: { produtos: { select: { subtotal: true, etapa: true } }, servicos: { select: { subtotal: true, etapa: true } } } });
    const v = valoresEtapa(o, itens.produtos, itens.servicos, d.numero);
    if (!itens.produtos.some((i) => i.etapa === d.numero) && !itens.servicos.some((i) => i.etapa === d.numero)) throw new OsError(`Nenhum item da OS está na etapa ${d.numero}: marque a etapa nos itens (Editar OS)`);
    if (!(v.total > 0)) throw new OsError(`A etapa ${d.numero} não tem valor a faturar`);
    const n = Math.trunc(d.parcelas) || 1;
    if (n < 1 || n > 120) throw new OsError("Informe de 1 a 120 parcelas");
    if (!d.primeiroVencimento) throw new OsError("Informe o vencimento da 1ª parcela");
    // empresa dos serviços da etapa: vazio = a própria da OS (a principal, na OS antiga sem empresa)
    let fora: string | null = d.empresaServicosId || null;
    if (fora) {
      const principal = (await tx.empresa.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } }))?.id ?? null;
      const e = await tx.empresa.findUnique({ where: { id: fora }, select: { id: true, ativa: true, razaoSocial: true } });
      if (!e) throw new OsError("A empresa escolhida para os serviços não existe mais");
      if (e.id === (o.empresaId ?? principal)) fora = null;
      else if (!e.ativa) throw new OsError(`A empresa ${e.razaoSocial} está inativa`);
    }
    const parcelas = gerarParcelas(v.total, n, d.primeiroVencimento, d.intervaloDias || 30, d.formaPagamentoId ?? "").map((p, i) => ({
      numero: i + 1, vencimento: parseDia(p.vencimento), valor: D(lerNumero(p.valor) ?? 0), formaPagamentoId: d.formaPagamentoId || null, ...cartao(d.bandeira, d.vezes),
    }));
    const nome = d.nome?.trim() || null;
    await tx.osEtapa.create({ data: { osId, numero: d.numero, nome, empresaServicosId: fora, totalProdutos: D(v.totalProdutos), totalServicos: D(v.totalServicos), desconto: D(v.desconto), total: D(v.total), usuarioNome: u.nome } });
    await lancarContas(tx, o, v, parcelas, fora, { numero: d.numero, rotulo: `etapa ${d.numero}` });
    await reajustarParcelasOs(tx, osId);
    await tx.osHistorico.create({ data: { osId, descricao: `Etapa ${d.numero}${nome ? ` (${nome})` : ""} faturada: ${v.total.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} em ${n}x`, situacao: o.situacaoCfg?.nome ?? null, usuarioNome: u.nome, usuarioId: u.id } });
    return { ...v, parcelas: n };
  }, { timeout: 30000 });
}

/** Desfaz o faturamento da etapa: apaga as contas dela (em aberto, sem boleto ativo e sem nota) e destrava os itens. */
export async function desfazerEtapa(osId: string, numero: number, u: Usuario) {
  return prisma.$transaction(async (tx) => {
    const o = await travar(tx, osId);
    const etapa = await tx.osEtapa.findUnique({ where: { osId_numero: { osId, numero } } });
    if (!etapa) throw new OsError(`A etapa ${numero} não está faturada`);
    const notas = await tx.notaFiscal.count({ where: { origemTipo: "OS", origemId: osId, osEtapa: numero, status: { in: ["AUTORIZADA", "ENVIADA"] } } });
    if (notas) throw new OsError(`A etapa ${numero} tem nota fiscal autorizada: cancele a nota antes`);
    const boletos = await tx.boleto.count({ where: { situacao: { in: BOLETOS_ATIVOS }, lancamento: { origemTipo: "OS", origemId: osId, osEtapa: numero } } });
    if (boletos) throw new OsError(`A etapa ${numero} tem boleto registrado no Inter: cancele o boleto antes`);
    await cancelarRecebimentos(tx, "OS", osId, false, { osEtapa: numero });
    await tx.osEtapa.delete({ where: { id: etapa.id } });
    await reajustarParcelasOs(tx, osId);
    await tx.osHistorico.create({ data: { osId, descricao: `Faturamento da etapa ${numero} desfeito (contas apagadas)`, situacao: o.situacaoCfg?.nome ?? null, usuarioNome: u.nome, usuarioId: u.id } });
  }, { timeout: 30000 });
}
