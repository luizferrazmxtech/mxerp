import type { Lancamento } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import { LOJA_ATUAL } from "@/lib/empresa/loja";
import { garantirPadroes } from "@/lib/financeiro/padroes";
import type { BemRecebido } from "@/lib/financeiro/permuta";
import { tituloVistoria } from "./vistorias";

/**
 * Loja de veículos: o usado recebido na troca. A venda nasce de uma proposta aprovada (mesmo veículo e mesmo cliente);
 * os pagamentos "usado na troca" da proposta, com a vistoria de cada um, dizem o que a loja recebeu e por quanto.
 */

type VendaDaTroca = { id: string; numero: number; clienteId: string | null; itens: { produtoId: string }[] };

/** Proposta que virou esta venda: a que já aponta para ela ou a aprovada do mesmo veículo para o mesmo cliente. */
export async function negociacaoDaVenda(tx: Tx, v: VendaDaTroca) {
  const include = { pagamentos: { orderBy: { ordem: "asc" as const }, include: { vistoria: true } } };
  const ligada = await tx.negociacao.findFirst({ where: { vendaRef: v.id }, include });
  if (ligada) return ligada;
  if (!v.clienteId || !v.itens.length) return null;
  return tx.negociacao.findFirst({
    where: { situacao: "APROVADA", clienteId: v.clienteId, produtoId: { in: v.itens.map((i) => i.produtoId) } },
    orderBy: { analisadoEm: "desc" }, include,
  });
}

const descricaoDoUsado = (vis: { numero: number; marca: string | null; modelo: string | null; versao: string | null; anoModelo: number | null; placa: string | null }, vendaNumero: number) =>
  `Compra do usado ${tituloVistoria(vis)}${vis.placa ? ` ${vis.placa}` : ""} (vistoria nº ${vis.numero}) – troca na venda nº ${vendaNumero}`;

/**
 * Bens que compensam a conta a receber de uma venda paga com troca / permuta: os usados da proposta. Uma conta com o
 * valor de um usado fica com ele; uma conta com a soma de todos fica com todos. Sem proposta (ou sem bater), devolve
 * vazio e a compensação lança um bem genérico. Aproveita para marcar a proposta como vendida.
 */
export async function bensDaTroca(tx: Tx, receb: Pick<Lancamento, "id" | "origemTipo" | "origemId" | "valor">): Promise<BemRecebido[]> {
  if (receb.origemTipo !== "VENDA" || !receb.origemId) return [];
  const v = await tx.venda.findUnique({ where: { id: receb.origemId }, select: { id: true, numero: true, clienteId: true, itens: { select: { produtoId: true } } } });
  if (!v) return [];
  const n = await negociacaoDaVenda(tx, v);
  if (!n) return [];
  if (n.situacao === "APROVADA") await tx.negociacao.update({ where: { id: n.id }, data: { situacao: "VENDIDA", vendaRef: v.id } });
  const trocas = n.pagamentos.filter((p) => p.tipo === "TROCA" && p.vistoria);
  if (!trocas.length) return [];
  const bem = (p: (typeof trocas)[number]): BemRecebido => ({
    descricao: descricaoDoUsado(p.vistoria!, v.numero), valor: Number(p.valor),
    observacao: `Proposta nº ${n.numero}${p.vistoria!.produtoId ? "" : ". O usado ainda não entrou no estoque: Veículos › Vistorias do usado › Dar entrada no estoque"}`,
  });
  const valor = Number(receb.valor);
  const soma = trocas.reduce((s, p) => s + Number(p.valor), 0);
  if (Math.abs(soma - valor) <= 0.009) return trocas.map(bem);
  // uma conta por usado: fica com o de mesmo valor que ainda não foi lançado nesta venda
  const jaLancados = (await tx.lancamento.findMany({ where: { tipo: "PAGAR", permutaDe: { is: { origemTipo: "VENDA", origemId: v.id } } }, select: { descricao: true } })).map((l) => l.descricao);
  const livre = trocas.find((p) => Math.abs(Number(p.valor) - valor) <= 0.009 && !jaLancados.includes(descricaoDoUsado(p.vistoria!, v.numero)));
  return livre ? [bem(livre)] : [];
}

/** Venda cancelada (ou apagada): a proposta que tinha virado venda volta a ficar aprovada. */
export async function liberarNegociacaoDaVenda(tx: Tx, vendaId: string) {
  await tx.negociacao.updateMany({ where: { vendaRef: vendaId, situacao: "VENDIDA" }, data: { situacao: "APROVADA", vendaRef: null } });
}

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
export const FORMA_FINANCIAMENTO = "Financiamento";

/** As formas que a venda de uma proposta usa: as padrão (entre elas a troca / permuta) e, com financiamento, "Financiamento". */
export async function garantirFormasDaProposta(financiamento: boolean) {
  await prisma.$transaction(async (tx) => {
    await garantirPadroes(tx);
    if (financiamento) await tx.formaPagamento.upsert({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: FORMA_FINANCIAMENTO } }, create: { nome: FORMA_FINANCIAMENTO, tPag: "99", diasPrazo: 5 }, update: {} });
  });
}

type PagamentoDaProposta = {
  tipo: string; valor: unknown; vezes: number | null; retorno: string | null; prazo: number | null; parcela: unknown; observacao: string | null;
  financeira: { nome: string } | null;
  vistoria: { numero: number; marca: string | null; modelo: string | null; versao: string | null; anoModelo: number | null; placa: string | null } | null;
};

/**
 * Parcelas da venda gerada de uma proposta aprovada: uma por pagamento combinado, já com a forma de pagamento da
 * empresa (usado na troca = a forma de troca / permuta; financiamento = "Financiamento", criada se faltar). O que não
 * tiver forma parecida fica em branco para quem fecha a venda escolher.
 */
export async function parcelasDaProposta(pagamentos: PagamentoDaProposta[], vencimento: string) {
  await garantirFormasDaProposta(pagamentos.some((p) => p.tipo === "FINANCIAMENTO"));
  const formas = await prisma.formaPagamento.findMany({ where: { ativa: true }, select: { id: true, nome: true, tPag: true, permuta: true, carteiraFornecedor: true }, orderBy: { nome: "asc" } });
  const usaveis = formas.filter((f) => !f.carteiraFornecedor);
  const porTipo = (tPag: string[], nome?: RegExp) => usaveis.find((f) => !f.permuta && tPag.includes(f.tPag))?.id ?? (nome ? usaveis.find((f) => nome.test(f.nome))?.id : undefined) ?? "";
  const forma = (tipo: string) =>
    tipo === "TROCA" ? usaveis.find((f) => f.permuta)?.id ?? ""
    : tipo === "FINANCIAMENTO" ? usaveis.find((f) => f.nome === FORMA_FINANCIAMENTO)?.id ?? usaveis.find((f) => /financ/i.test(f.nome))?.id ?? ""
    : tipo === "DINHEIRO" ? porTipo(["01"])
    : tipo === "PIX" ? porTipo(["17"])
    : tipo === "TRANSFERENCIA" ? porTipo(["16", "18"], /transfer|dep[oó]sito|ted/i)
    : tipo === "CARTAO_DEBITO" ? porTipo(["04"])
    : tipo === "CARTAO_CREDITO" ? porTipo(["03"])
    : tipo === "CHEQUE" ? porTipo(["02"], /cheque/i)
    : tipo === "CONSORCIO" ? porTipo([], /cons[oó]rcio/i)
    : "";
  return pagamentos.map((p) => ({
    vencimento, valor: Number(p.valor).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }), formaPagamentoId: forma(p.tipo), bandeira: "",
    vezes: p.tipo === "CARTAO_CREDITO" && p.vezes ? String(p.vezes) : "",
    observacao: [
      p.tipo === "TROCA" && p.vistoria ? `Usado na troca: ${tituloVistoria(p.vistoria)}${p.vistoria.placa ? ` ${p.vistoria.placa}` : ""} (vistoria nº ${p.vistoria.numero})` : "",
      p.tipo === "FINANCIAMENTO" ? [p.financeira?.nome, p.retorno, p.prazo ? `${p.prazo}x${p.parcela != null ? ` de ${brl(Number(p.parcela))}` : ""}` : ""].filter(Boolean).join(" · ") : "",
      p.observacao ?? "",
    ].filter(Boolean).join(" · "),
  }));
}

/**
 * Onde o usado de uma vistoria foi parar depois da troca: a venda em que ele entrou como pagamento e a conta a pagar
 * (compensada) que o financeiro lançou por ele. Nulo enquanto a proposta não virou venda.
 */
export async function trocaDaVistoria(vistoria: { id: string; numero: number }) {
  const pg = await prisma.negociacaoPagamento.findFirst({
    where: { vistoriaId: vistoria.id, tipo: "TROCA", negociacao: { is: { situacao: "VENDIDA", vendaRef: { not: null } } } },
    select: { valor: true, negociacao: { select: { vendaRef: true } } },
  });
  const vendaId = pg?.negociacao.vendaRef;
  if (!vendaId) return null;
  const venda = await prisma.venda.findUnique({ where: { id: vendaId }, select: { id: true, numero: true, situacao: true } });
  if (!venda || venda.situacao === "CANCELADA") return null;
  const contas = await prisma.lancamento.findMany({ where: { tipo: "PAGAR", compensado: true, permutaDe: { is: { origemTipo: "VENDA", origemId: venda.id } } }, select: { id: true, descricao: true, valor: true } });
  const conta = contas.find((c) => c.descricao.includes(`(vistoria nº ${vistoria.numero})`)) ?? null;
  return { venda: { id: venda.id, numero: venda.numero }, valor: Number(pg.valor), conta: conta ? { id: conta.id, valor: Number(conta.valor) } : null };
}
