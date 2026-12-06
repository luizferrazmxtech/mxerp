import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { brl, data } from "@/lib/ui/format";
import { normalizar } from "@/lib/migracao/planilha";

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

/** O que a busca da conciliação entende do texto digitado: nome/descrição (sem acento), CPF/CNPJ ou valor. */
export function termosDaBusca(q: string | null | undefined) {
  const bruto = (q ?? "").trim();
  if (!bruto) return null;
  const num = /^-?[\d.,\s]+$/.test(bruto) ? Math.abs(Number(bruto.replace(/[\s.]/g, "").replace(",", "."))) : NaN;
  return { texto: normalizar(bruto), num: Number.isFinite(num) && num > 0 ? num : null, doc: bruto.replace(/\D/g, "") };
}

/** Busca das abas: nome/descrição (sem acento), CPF/CNPJ ou valor ("1400", "1.400,00", "-1400"). */
export function buscador(q: string | null | undefined) {
  const t = termosDaBusca(q);
  if (!t) return null;
  return (campos: (string | null | undefined)[], valores: number[], docs: (string | null | undefined)[] = []) =>
    (t.num !== null && valores.some((v) => Math.abs(Math.abs(v) - t.num!) < 0.01))
    || (t.doc.length >= 5 && docs.some((d) => d?.includes(t.doc)))
    || normalizar(campos.filter(Boolean).join(" ")).includes(t.texto);
}

/** Quantas linhas conciliadas a busca traz para a tela (as mais recentes); o total achado vai junto. */
export const LIMITE_DA_BUSCA = 1000;
// As formas com acento de cada letra: o texto digitado chega sem acento (`normalizar`) e tem que achar "João" por
// "joao". Trocar os acentos do texto de cada linha no banco (translate) custava mais que a consulta inteira; a
// expressão regular com as variantes de cada letra dá o mesmo resultado em menos da metade do tempo.
const VARIANTES: Record<string, string> = { a: "aáàâãäåÁÀÂÃÄÅ", e: "eéèêëÉÈÊË", i: "iíìîïÍÌÎÏ", o: "oóòôõöÓÒÔÕÖ", u: "uúùûüÚÙÛÜ", c: "cçÇ", n: "nñÑ", y: "yýÿÝ" };
const LETRAS = `a-z0-9${Object.values(VARIANTES).map((v) => v.slice(1)).join("")}`;
const curinga = (s: string) => `%${s.replace(/[\\%_]/g, (c) => "\\" + c)}%`;

/**
 * O texto da busca (já sem acento nem pontuação) virado em duas condições sobre o texto da linha em minúsculas:
 * `previa`, um LIKE barato que descarta quase tudo, e `exata`, a expressão regular que aceita cada letra com ou sem
 * acento e qualquer pontuação entre as palavras. null quando não há palavra (aí tudo casa, como no `buscador`).
 */
export function padroesDaBusca(texto: string) {
  const palavras = texto.split(" ").filter(Boolean);
  if (!palavras.length) return null;
  return {
    previa: `%${palavras.map((p) => p.replace(/[aeioucny]/g, "_")).join("%")}%`,
    exata: palavras.map((p) => [...p].map((l) => (VARIANTES[l] ? `[${VARIANTES[l]}]` : l)).join("")).join(`[^${LETRAS}]+`),
  };
}

/**
 * Busca nas linhas conciliadas e ignoradas do extrato INTEIRO (ou do mês/conta escolhidos), feita no banco: devolve
 * os ids das mais recentes que casam e o total achado. Antes a tela buscava só dentro das 1.000 linhas mais recentes:
 * um lançamento antigo não aparecia sem escolher o mês dele. A regra é a mesma do `buscador` (que a tela continua
 * aplicando no que vai mostrar): valor igual, CPF/CNPJ contido, ou o texto contido na descrição do extrato, das
 * contas e no nome das pessoas, sem acento nem pontuação.
 */
export async function buscarConciliadas(o: { q: string; conta?: string; mes?: string; limite?: number }): Promise<{ ids: string[]; total: number }> {
  const t = termosDaBusca(o.q);
  if (!t) return { ids: [], total: 0 };
  const { sqlDaEstrutura } = await import("@/lib/empresa/loja");
  const daEmpresa = await sqlDaEstrutura(`c."empresaId"`);
  const daConta = o.conta ? Prisma.sql` AND t."contaBancariaId" = ${o.conta}` : Prisma.empty;
  const faixa = o.mes ? faixaMes(o.mes) : null;
  const doMes = faixa ? Prisma.sql` AND t."data" >= ${faixa.gte} AND t."data" < ${faixa.lt}` : Prisma.empty;
  const p = padroesDaBusca(t.texto);
  const porTexto = p ? Prisma.sql`(b.txt LIKE ${p.previa} AND b.txt ~ ${p.exata})` : Prisma.sql`TRUE`;
  const porValor = t.num !== null ? Prisma.sql`abs(abs(b.valor) - ${t.num}::numeric) < 0.01 OR ` : Prisma.empty;
  const porDoc = t.doc.length >= 5 ? Prisma.sql`b."contraparteDocumento" LIKE ${curinga(t.doc)} OR b.docs LIKE ${curinga(t.doc)} OR ` : Prisma.empty;
  const linhas = await prisma.$queryRaw<{ id: string; total: number }[]>`
    WITH b AS MATERIALIZED (
      SELECT t."id", t."data", t."dataHora", t."createdAt", t."valor", t."contraparteDocumento", x.docs,
             lower(concat_ws(' ', t."descricao", x.txt)) txt
        FROM "TransacaoBancaria" t
        JOIN "ContaBancaria" c ON c.id = t."contaBancariaId"
        LEFT JOIN LATERAL (
          SELECT string_agg(concat_ws(' ', l."descricao", p."nome", p."fantasia"), ' ') txt, string_agg(p."documento", ' ') docs
            FROM "Lancamento" l LEFT JOIN "Pessoa" p ON p.id = l."pessoaId"
           WHERE l."transacaoId" = t."id"
        ) x ON TRUE
       WHERE t."situacao" IN ('CONCILIADA', 'IGNORADA')${daEmpresa}${daConta}${doMes}
    )
    SELECT b."id", COUNT(*) OVER ()::int total
      FROM b
     WHERE ${porValor}${porDoc}${porTexto}
     ORDER BY b."data" DESC, b."dataHora" DESC NULLS LAST, b."createdAt" DESC, b."id" ASC
     LIMIT ${o.limite ?? LIMITE_DA_BUSCA}`;
  return { ids: linhas.map((l) => l.id), total: linhas[0]?.total ?? 0 };
}
