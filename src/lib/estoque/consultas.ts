import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { lojaAtualId, sqlDoGrupo } from "@/lib/empresa/loja";
import type { SituacaoAtivo } from "@/lib/itens/ativos";
import { wherePalavras } from "@/lib/busca/palavras";
import { situacaoEstoque, type SituacaoEstoque } from "@/lib/itens/estoqueSituacao";

export type LinhaEstoque = {
  id: string;
  codigo: string;
  nome: string;
  unidade: string;
  precoVenda: number;
  /** só no PDV de empresa com tabela à vista/parcelado: os dois preços, para a forma de pagamento escolher */
  precoAVista?: number;
  precoParcelado?: number | null;
  fisico: number;
  reservado: number;
  falta: number;
  disponivel: number;
  /** livre nos carros das equipes (fora do disponível da loja) */
  nosCarros: number;
  locais: string | null; // "A-01 (2), B-02 (3)"
  minimo: number;
  maximo: number | null;
  situacao: SituacaoEstoque;
  ativo: boolean;
};

export type FiltroEstoque = "falta" | "abaixo" | "reservado" | "pendente";

/** Filtros dos cartões da consulta de estoque (b = produto já com físico, reservado, falta e disponível). */
const FILTROS: Record<FiltroEstoque, Prisma.Sql> = {
  falta: Prisma.sql`b."controlaEstoque" AND b.disp <= 0`,
  abaixo: Prisma.sql`b."controlaEstoque" AND b.disp > 0 AND b."estoqueMinimo" > 0 AND b.disp < b."estoqueMinimo"`,
  reservado: Prisma.sql`b.reservado > 0`,
  pendente: Prisma.sql`b.falta > 0`,
};
export const ehFiltroEstoque = (f: string | undefined): f is FiltroEstoque => !!f && f in FILTROS;

export type ContagemEstoque = { total: number; controladas: number; falta: number; abaixo: number; reservado: number; pendente: number; filtrados: number };

type Consulta = {
  termo?: string;
  ativo?: SituacaoAtivo;
  /** só estes produtos (ex.: o do quadro "onde está reservado") */
  ids?: string[];
  filtro?: FiltroEstoque;
  skip?: number;
  take: number;
  /**
   * Busca de "digite para buscar" (PDV, formulários): escolhe primeiro os `take` produtos e só soma o estoque deles.
   * Sem isto soma o de todos os que casam com a busca, para os cartões e os filtros por situação (a contagem só
   * vale neste caso).
   */
  soPrimeiros?: boolean;
};

/**
 * Produtos com físico / reservado / disponível e onde estão, uma página por vez, com a contagem de cada cartão.
 * Tudo no banco: antes a tela trazia todos os produtos para filtrar e paginar aqui, e a busca do PDV somava o
 * estoque do cadastro inteiro a cada tecla.
 */
export async function consultarEstoque(c: Consulta): Promise<{ linhas: LinhaEstoque[]; contagem: ContagemEstoque }> {
  const loja = await lojaAtualId(); // saldo só dos depósitos da loja atual (e dos sem loja)
  const termo = (c.termo ?? "").trim();
  const ativo = c.ativo ?? "sim";
  const daLoja = Prisma.sql`(${loja}::text IS NULL OR d."empresaId" IS NULL OR d."empresaId" = ${loja})`;
  // código ou código de barras exato primeiro (IS TRUE: sem código de barras a comparação dá nulo e iria para a frente)
  const primeiro = (a: string) => Prisma.sql`(lower(${Prisma.raw(a)}.codigo) = ${termo.toLowerCase()} OR ${Prisma.raw(a)}.gtin = ${termo}) IS TRUE DESC, ${Prisma.raw(a)}.nome, ${Prisma.raw(a)}.id`;
  const rows = await prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    WITH c AS MATERIALIZED (
      SELECT p.id, p.codigo, p.nome, p.ativo, p.unidade, p.gtin, p."precoVenda", p."controlaEstoque", p."estoqueMinimo", p."estoqueMaximo"
        FROM "Produto" p
       WHERE ${ativo === "todos" ? Prisma.sql`TRUE` : ativo === "sim" ? Prisma.sql`p.ativo` : Prisma.sql`NOT p.ativo`}
         ${c.ids ? Prisma.sql`AND p.id = ANY(${c.ids})` : Prisma.empty}
         -- produto com variações não tem estoque próprio: aparecem as variações (cor, tamanho…)
         AND NOT EXISTS (SELECT 1 FROM "Produto" f WHERE f."paiId" = p.id)
         AND (p.gtin = ${termo} OR ${wherePalavras(termo, [Prisma.sql`p.nome`, Prisma.sql`p.codigo`, Prisma.sql`p.gtin`])})${await sqlDoGrupo("p.lojas")}
       ${c.soPrimeiros ? Prisma.sql`ORDER BY ${primeiro("p")} LIMIT ${c.take}` : Prisma.empty}
    ), s AS (
      SELECT sa."produtoId", SUM(sa.quantidade) fisico
        FROM "Saldo" sa JOIN "Local" l ON l.id = sa."localId" JOIN "Deposito" d ON d.id = l."depositoId"
       WHERE sa."produtoId" IN (SELECT id FROM c) AND ${daLoja}
       GROUP BY sa."produtoId"
    ), r AS (
      SELECT "produtoId",
             SUM(quantidade) FILTER (WHERE "localId" IS NOT NULL) reservado,
             SUM(quantidade) FILTER (WHERE "localId" IS NULL) falta
        FROM "Reserva" WHERE status = 'ATIVA' AND "produtoId" IN (SELECT id FROM c) GROUP BY "produtoId"
    ), t AS (
      SELECT sa."produtoId", SUM(sa.quantidade - COALESCE((SELECT SUM(rr.quantidade) FROM "Reserva" rr
               WHERE rr."produtoId" = sa."produtoId" AND rr."localId" = sa."localId" AND rr.status = 'ATIVA'), 0)) livre
        FROM "Saldo" sa JOIN "Local" l ON l.id = sa."localId" JOIN "Deposito" d ON d.id = l."depositoId"
       WHERE d."equipeId" IS NOT NULL AND sa."produtoId" IN (SELECT id FROM c) AND ${daLoja}
       GROUP BY sa."produtoId"
    ), b AS MATERIALIZED (
      SELECT c.*, COALESCE(s.fisico, 0) fisico, COALESCE(r.reservado, 0) reservado, COALESCE(r.falta, 0) falta, COALESCE(t.livre, 0) carros,
             COALESCE(s.fisico, 0) - COALESCE(r.reservado, 0) - COALESCE(t.livre, 0) disp
        FROM c LEFT JOIN s ON s."produtoId" = c.id LEFT JOIN r ON r."produtoId" = c.id LEFT JOIN t ON t."produtoId" = c.id
    ), n AS (
      SELECT COUNT(*)::int total, COUNT(*) FILTER (WHERE b."controlaEstoque")::int controladas,
             COUNT(*) FILTER (WHERE ${FILTROS.falta})::int n_falta, COUNT(*) FILTER (WHERE ${FILTROS.abaixo})::int n_abaixo,
             COUNT(*) FILTER (WHERE b."controlaEstoque" AND ${FILTROS.reservado})::int n_reservado,
             COUNT(*) FILTER (WHERE b."controlaEstoque" AND ${FILTROS.pendente})::int n_pendente,
             COUNT(*) FILTER (WHERE ${c.filtro ? FILTROS[c.filtro] : Prisma.sql`TRUE`})::int filtrados
        FROM b
    ), pg AS (
      SELECT b.*, row_number() OVER (ORDER BY ${primeiro("b")}) ordem
        FROM b WHERE ${c.filtro ? FILTROS[c.filtro] : Prisma.sql`TRUE`}
       ORDER BY ${primeiro("b")} LIMIT ${c.take} OFFSET ${c.skip ?? 0}
    )
    SELECT pg.*, lo.locais, n.total, n.controladas, n.n_falta, n.n_abaixo, n.n_reservado, n.n_pendente, n.filtrados
      FROM n LEFT JOIN pg ON TRUE
      LEFT JOIN LATERAL (
        SELECT string_agg(l.codigo || ' (' || trim(to_char(sa.quantidade, 'FM999999990.####'), '.') || ')', ', ' ORDER BY l.codigo) locais
          FROM "Saldo" sa JOIN "Local" l ON l.id = sa."localId" JOIN "Deposito" d ON d.id = l."depositoId"
         WHERE sa."produtoId" = pg.id AND sa.quantidade <> 0 AND ${daLoja}) lo ON TRUE
     ORDER BY pg.ordem`);
  const n = rows[0] ?? {};
  const contagem = {
    total: Number(n.total ?? 0), controladas: Number(n.controladas ?? 0), falta: Number(n.n_falta ?? 0), abaixo: Number(n.n_abaixo ?? 0),
    reservado: Number(n.n_reservado ?? 0), pendente: Number(n.n_pendente ?? 0), filtrados: Number(n.filtrados ?? 0),
  };
  const linhas = rows.filter((r) => r.id != null).map((r) => {
    const fisico = Number(r.fisico);
    const reservado = Number(r.reservado);
    const nosCarros = Number(r.carros);
    const disponivel = fisico - reservado - nosCarros;
    const minimo = Number(r.estoqueMinimo ?? 0);
    const maximo = r.estoqueMaximo == null ? null : Number(r.estoqueMaximo);
    return {
      id: r.id as string,
      codigo: r.codigo as string,
      nome: r.nome as string,
      unidade: r.unidade as string,
      precoVenda: Number(r.precoVenda),
      ativo: r.ativo !== false,
      fisico,
      reservado,
      falta: Number(r.falta),
      disponivel,
      nosCarros,
      locais: (r.locais as string) ?? null,
      minimo, maximo,
      situacao: situacaoEstoque(r.controlaEstoque === false ? null : disponivel, minimo, maximo),
    };
  });
  return { linhas, contagem };
}

/** Busca de produto com estoque para o "digite para buscar" (PDV, adicionar produto): só os primeiros `limite`. */
export async function buscarEstoque(termo = "", limite = 100, ativo: SituacaoAtivo = "sim"): Promise<LinhaEstoque[]> {
  return (await consultarEstoque({ termo, ativo, take: limite, soPrimeiros: true })).linhas;
}
