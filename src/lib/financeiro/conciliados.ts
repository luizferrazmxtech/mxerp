import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { brl, data } from "@/lib/ui/format";

/** Só o que a aba Conciliados mostra ou procura (o registro inteiro de cada conta, pessoa e categoria pesava megabytes). */
export const SELECT_CONCILIADA = {
  id: true, data: true, dataHora: true, createdAt: true, descricao: true, valor: true, situacao: true, motivo: true, contraparteDocumento: true,
  contaBancaria: { select: { nome: true } },
  lancamentos: { select: { id: true, descricao: true, idLegado: true, pessoa: { select: { nome: true, fantasia: true, documento: true } }, categoria: { select: { nome: true } }, centroCusto: { select: { nome: true } } } },
} satisfies Prisma.TransacaoBancariaSelect;
export type Conciliada = Prisma.TransacaoBancariaGetPayload<{ select: typeof SELECT_CONCILIADA }>;

/** Do mais novo para o mais antigo (data e hora do banco), com desempate fixo para as partes não se repetirem. */
export const ORDEM_CONCILIADAS: Prisma.TransacaoBancariaOrderByWithRelationInput[] = [{ data: "desc" }, { dataHora: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }, { id: "asc" }];

/** Primeiro dia do mês e do mês seguinte (UTC, como a coluna data do extrato). */
export const faixaMes = (m: string) => {
  const [a, mm] = m.split("-").map(Number);
  return { gte: new Date(Date.UTC(a, mm - 1, 1)), lt: new Date(Date.UTC(a, mm, 1)) };
};
export const ehMes = (m: string | null | undefined): m is string => /^\d{4}-(0[1-9]|1[0-2])$/.test(m ?? "");
export const horaSP = (d: Date | null) => (d ? d.toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }) : null);

/** Linha da aba Conciliados já pronta para desenhar (vai do servidor para o navegador, inteira ou em partes). */
export type LinhaConciliada = {
  id: string; data: string; hora: string | null; descricao: string; conta: string; valor: string; saida: boolean;
  situacao: "CONCILIADA" | "BOLETO" | "IGNORADA";
  contas: { id: string; descricao: string; avulso: boolean; pessoa: string | null }[];
  categorias: string; centros: string;
};

export function linhaConciliada(t: Conciliada): LinhaConciliada {
  return {
    id: t.id, data: data(t.data), hora: horaSP(t.dataHora), descricao: t.descricao, conta: t.contaBancaria.nome, valor: brl(t.valor), saida: Number(t.valor) < 0,
    situacao: t.situacao === "IGNORADA" ? (t.motivo === "BOLETO_INTER" ? "BOLETO" : "IGNORADA") : "CONCILIADA",
    contas: t.lancamentos.map((l) => ({ id: l.id, descricao: l.descricao, avulso: l.idLegado === `extrato:${t.id}`, pessoa: l.pessoa?.nome ?? null })),
    categorias: [...new Set(t.lancamentos.map((l) => l.categoria.nome))].join(", "),
    centros: [...new Set(t.lancamentos.map((l) => l.centroCusto?.nome).filter(Boolean))].join(", "),
  };
}

/** Primeira parte do mês que a tela já traz pronta; o resto chega em partes, com a barra de progresso. */
export const PRIMEIRA_PARTE_DO_MES = 200;
export const PARTE_DO_MES = 400;

/**
 * Uma parte das linhas conciliadas de um mês, na ordem da tela (a separação por empresa vem do Prisma).
 * Continua a partir da última linha recebida (`depois`), não de uma posição: se uma linha for desfeita ou
 * conciliada enquanto o resto ainda está chegando, nenhuma outra é pulada nem repetida. A comparação é feita
 * aqui, e não com o `cursor` do Prisma, que devolve vazio quando a linha de referência saiu do filtro (desfeita).
 */
export async function conciliadasDoMes(o: { mes: string; conta?: string; depois?: string; quantas: number }) {
  const filtros: Prisma.TransacaoBancariaWhereInput[] = [{ situacao: { in: ["CONCILIADA", "IGNORADA"] }, ...(o.conta ? { contaBancariaId: o.conta } : {}), data: faixaMes(o.mes) }];
  if (o.depois) {
    const c = await prisma.transacaoBancaria.findUnique({ where: { id: o.depois }, select: { id: true, data: true, dataHora: true, createdAt: true } });
    if (!c) return [];
    // mesma ordem de ORDEM_CONCILIADAS: data ↓, hora ↓ (sem hora por último), chegada ↓, id ↑
    const empate: Prisma.TransacaoBancariaWhereInput = { OR: [{ createdAt: { lt: c.createdAt } }, { createdAt: c.createdAt, id: { gt: c.id } }] };
    filtros.push({
      OR: [
        { data: { lt: c.data } },
        { data: c.data, ...(c.dataHora ? { OR: [{ dataHora: { lt: c.dataHora } }, { dataHora: null }, { dataHora: c.dataHora, ...empate }] } : { dataHora: null, ...empate }) },
      ],
    });
  }
  return prisma.transacaoBancaria.findMany({ where: { AND: filtros }, select: SELECT_CONCILIADA, orderBy: ORDEM_CONCILIADAS, take: o.quantas });
}
