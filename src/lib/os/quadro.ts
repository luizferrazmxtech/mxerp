import type { Prisma, SituacaoOsConfig } from "@prisma/client";
import { prisma } from "@/lib/db";

/**
 * Quadro (kanban) das OS: cada coluna mostra as primeiras OS na ordem escolhida, e "Mostrar todas" abre a coluna
 * inteira. Com o período "Todos" a coluna das OS encerradas tem o histórico inteiro, e montar um cartão para cada
 * uma deixava a tela com vários MB (9,7 MB com 900 OS). A quantidade e o valor no alto da coluna são sempre os de
 * todas as OS dela.
 */
export const LIMITE_COLUNA = 100;
/** Coluna aberta por "Mostrar todas": até aqui (o que passar, só pela busca ou pela lista). */
export const TETO_COLUNA = 1000;

/** O que a lista e os cartões mostram de cada OS além dos campos dela. */
const INCLUIR = {
  cliente: { select: { id: true, nome: true, fantasia: true } }, situacaoCfg: true, tecnico: { select: { nome: true } },
  equipamentos: { select: { equipamento: true }, orderBy: { ordem: "asc" } },
} satisfies Prisma.OrdemServicoInclude;

type Ordem = Prisma.OrdemServicoOrderByWithRelationInput[];

/** OS com o que a lista e o quadro mostram. */
export const buscarOrdens = (where: Prisma.OrdemServicoWhereInput, orderBy: Ordem, pagina: { skip?: number; take?: number } = {}) =>
  prisma.ordemServico.findMany({ where, orderBy, ...pagina, include: INCLUIR });

/**
 * Dados do quadro. Primeiro só os números de cada coluna (quantas OS, quanto somam e quais aparecem); os dados
 * completos vêm só das OS que viram cartão. Antes vinham até 1.000 OS inteiras de uma vez, mostradas ou não, e
 * passando de 1.000 as mais antigas sumiam do quadro sem aviso, mesmo em aberto.
 */
export async function carregarQuadro(o: {
  where: Prisma.OrdemServicoWhereInput; orderBy: Ordem; situacoes: SituacaoOsConfig[];
  /** situação escolhida no filtro: a coluna dela aparece mesmo se estiver marcada para não exibir */
  filtrada?: string;
  /** coluna aberta por "Mostrar todas" */
  aberta?: string;
  limite?: number;
}) {
  const colunas = o.situacoes.filter((s) => s.exibir || o.filtrada === s.id);
  const limite = o.limite ?? LIMITE_COLUNA;
  const [somas, ids] = await Promise.all([
    prisma.ordemServico.groupBy({ by: ["situacaoId"], where: o.where, _count: { _all: true }, _sum: { total: true } }),
    Promise.all(colunas.map((s) => prisma.ordemServico.findMany({
      where: { AND: [o.where, { situacaoId: s.id }] }, orderBy: o.orderBy, take: o.aberta === s.id ? TETO_COLUNA : limite, select: { id: true },
    }))),
  ]);
  const mostradas = ids.flat().map((x) => x.id);
  // na ordem escolhida, como as colunas: cada coluna fica com as suas, na mesma ordem
  const cartoes = mostradas.length ? await buscarOrdens({ id: { in: mostradas } }, o.orderBy) : [];
  return {
    colunas,
    totais: new Map(somas.map((g) => [g.situacaoId, { n: g._count._all, valor: Number(g._sum.total ?? 0) }])),
    cartoes,
  };
}
