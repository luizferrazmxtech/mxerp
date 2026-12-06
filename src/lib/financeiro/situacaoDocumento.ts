import type { OrigemDocumento } from "@prisma/client";
import { prisma } from "@/lib/db";
import { diaSP } from "@/lib/datas";

/** Situação financeira de uma venda/OS na lista (coluna "Financeiro"). */
export type SituacaoFinanceira = {
  chave: "pago" | "atrasado" | "falha" | "processando" | "emitido" | "aberto";
  rotulo: string;
  pilula: string;
  /** detalhe no title (parcelas pagas, vencimento, erro do boleto) */
  dica: string;
  /** "2/3 pagas" quando parte das parcelas já foi recebida */
  parcial?: string;
  /** vencimento de cada parcela, em ordem (coluna "Vencimento" das listas) */
  parcelas: ParcelaVencimento[];
};

export type ParcelaVencimento = { vencimento: Date; pago: boolean; vencida: boolean };

const PILULA = {
  verde: "border-emerald-300 bg-emerald-50 text-emerald-700",
  vermelho: "border-red-300 bg-red-50 text-red-700",
  amarelo: "border-amber-300 bg-amber-50 text-amber-800",
  azul: "border-sky-300 bg-sky-50 text-sky-700",
  cinza: "border-slate-300 bg-slate-50 text-slate-700",
};

type Parcela = { pagoEm: Date | null; vencimento: Date; boletos: { situacao: string; erro: string | null; createdAt: Date }[] };

const dataBr = (d: Date) => d.toLocaleDateString("pt-BR", { timeZone: "UTC" });

/**
 * Resume as contas a receber de um documento numa situação só, na ordem do que pede atenção:
 * pago (tudo recebido) › atrasado › falha no boleto › boleto em processamento › boleto emitido › em aberto (sem boleto).
 * Sem conta a receber (orçamento, situação que não lança financeiro, cancelada) → null.
 */
export function resumirFinanceiro(parcelas: Parcela[], hoje = diaSP()): SituacaoFinanceira | null {
  if (!parcelas.length) return null;
  const venc: ParcelaVencimento[] = [...parcelas]
    .sort((a, b) => a.vencimento.getTime() - b.vencimento.getTime())
    .map((p) => ({ vencimento: p.vencimento, pago: !!p.pagoEm, vencida: !p.pagoEm && p.vencimento < hoje }));
  const abertas = parcelas.filter((p) => !p.pagoEm);
  const pagas = parcelas.length - abertas.length;
  const parcial = pagas && abertas.length ? `${pagas}/${parcelas.length} pagas` : undefined;
  if (!abertas.length) return { chave: "pago", rotulo: "Pago", pilula: PILULA.verde, dica: parcelas.length > 1 ? `${parcelas.length} parcelas recebidas` : "Recebido", parcelas: venc };
  // boleto que vale para cada parcela em aberto: o mais novo que não foi cancelado
  const boleto = (p: Parcela) => p.boletos.filter((b) => !["CANCELADO", "EXPIRADO"].includes(b.situacao)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  const vencidas = abertas.filter((p) => p.vencimento < hoje);
  if (vencidas.length) {
    const v = vencidas.map((p) => p.vencimento).sort((a, b) => a.getTime() - b.getTime())[0];
    return { chave: "atrasado", rotulo: "Atrasado", pilula: PILULA.vermelho, dica: `${vencidas.length} parcela(s) vencida(s) desde ${dataBr(v)}`, parcial, parcelas: venc };
  }
  const bs = abertas.map(boleto);
  const falha = bs.find((b) => b && ["ERRO", "FALHA_EMISSAO"].includes(b.situacao));
  if (falha) return { chave: "falha", rotulo: "Falha no boleto", pilula: PILULA.vermelho, dica: falha.erro || "O Inter não registrou o boleto; emita de novo", parcial, parcelas: venc };
  if (bs.some((b) => b && ["EMITINDO", "EM_PROCESSAMENTO"].includes(b.situacao))) {
    return { chave: "processando", rotulo: "Boleto em processamento", pilula: PILULA.amarelo, dica: "O Inter ainda está registrando o boleto", parcial, parcelas: venc };
  }
  const proximo = abertas.map((p) => p.vencimento).sort((a, b) => a.getTime() - b.getTime())[0];
  if (bs.every((b) => b && ["A_RECEBER", "ATRASADO", "PROTESTO"].includes(b.situacao))) {
    return { chave: "emitido", rotulo: "Boleto emitido", pilula: PILULA.azul, dica: `Próximo vencimento ${dataBr(proximo)}`, parcial, parcelas: venc };
  }
  return { chave: "aberto", rotulo: "Em aberto", pilula: PILULA.cinza, dica: `${bs.some(Boolean) ? "Parte das parcelas sem boleto. " : ""}Próximo vencimento ${dataBr(proximo)}`, parcial, parcelas: venc };
}

/**
 * Situação financeira de cada documento (venda ou OS), pelas contas a receber que ele gerou, inclusive as que foram
 * juntadas num título agrupado. Cada origemId é consultado como referência exata: a parcela dos serviços de uma OS
 * faturada por outra empresa do grupo também conta (é a situação do próprio documento, não uma lista de outra loja).
 */
export async function situacoesFinanceiras(origemTipo: Extract<OrigemDocumento, "VENDA" | "OS">, ids: string[]): Promise<Map<string, SituacaoFinanceira | null>> {
  const res = new Map<string, SituacaoFinanceira | null>();
  if (!ids.length) return res;
  const sel = { id: true, origemId: true, pagoEm: true, vencimento: true, boletos: { select: { situacao: true, erro: true, createdAt: true } } } as const;
  const [diretas, agrupadas] = await Promise.all([
    prisma.lancamento.findMany({ where: { tipo: "RECEBER", origemTipo, OR: ids.map((origemId) => ({ origemId })) }, select: sel }),
    prisma.lancamentoAgrupado.findMany({ where: { origemTipo, OR: ids.map((origemId) => ({ origemId })) }, select: { origemId: true, lancamentoId: true } }),
  ]);
  const titulos = agrupadas.length ? await prisma.lancamento.findMany({ where: { OR: [...new Set(agrupadas.map((a) => a.lancamentoId))].map((id) => ({ id })) }, select: sel }) : [];
  const titulo = new Map(titulos.map((t) => [t.id, t]));
  const porDoc = new Map<string, Parcela[]>();
  const somar = (doc: string, p: Parcela) => porDoc.set(doc, [...(porDoc.get(doc) ?? []), p]);
  for (const l of diretas) if (l.origemId) somar(l.origemId, l);
  // um título agrupado conta uma vez para cada documento que ele juntou
  const vistos = new Set<string>();
  for (const a of agrupadas) {
    const t = titulo.get(a.lancamentoId);
    if (!a.origemId || !t || vistos.has(`${a.origemId}:${t.id}`)) continue;
    vistos.add(`${a.origemId}:${t.id}`);
    somar(a.origemId, t);
  }
  const hoje = diaSP();
  for (const id of ids) res.set(id, resumirFinanceiro(porDoc.get(id) ?? [], hoje));
  return res;
}
