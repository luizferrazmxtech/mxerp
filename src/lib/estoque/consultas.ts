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

/** Lista de produtos com físico / reservado / disponível e onde estão. */
export async function buscarEstoque(termo = "", limite = 100, ativo: SituacaoAtivo = "sim"): Promise<LinhaEstoque[]> {
  const loja = await lojaAtualId(); // saldo só dos depósitos da loja atual (e dos sem loja)
  const rows = await prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    WITH s AS (
      SELECT sa."produtoId", SUM(sa.quantidade) fisico,
             string_agg(l.codigo || ' (' || trim(to_char(sa.quantidade, 'FM999999990.####'), '.') || ')', ', ' ORDER BY l.codigo)
               FILTER (WHERE sa.quantidade <> 0) locais
        FROM "Saldo" sa JOIN "Local" l ON l.id = sa."localId" JOIN "Deposito" d ON d.id = l."depositoId"
       WHERE ${loja}::text IS NULL OR d."empresaId" IS NULL OR d."empresaId" = ${loja}
       GROUP BY sa."produtoId"
    ), r AS (
      SELECT "produtoId",
             SUM(quantidade) FILTER (WHERE "localId" IS NOT NULL) reservado,
             SUM(quantidade) FILTER (WHERE "localId" IS NULL) falta
        FROM "Reserva" WHERE status = 'ATIVA' GROUP BY "produtoId"
    ), t AS (
      SELECT sa."produtoId", SUM(sa.quantidade - COALESCE((SELECT SUM(rr.quantidade) FROM "Reserva" rr
               WHERE rr."produtoId" = sa."produtoId" AND rr."localId" = sa."localId" AND rr.status = 'ATIVA'), 0)) livre
        FROM "Saldo" sa JOIN "Local" l ON l.id = sa."localId" JOIN "Deposito" d ON d.id = l."depositoId"
       WHERE d."equipeId" IS NOT NULL AND (${loja}::text IS NULL OR d."empresaId" IS NULL OR d."empresaId" = ${loja})
       GROUP BY sa."produtoId"
    )
    SELECT p.id, p.codigo, p.nome, p.ativo, p.unidade, p."precoVenda", p."controlaEstoque", p."estoqueMinimo", p."estoqueMaximo",
           COALESCE(s.fisico,0) fisico, COALESCE(r.reservado,0) reservado,
           COALESCE(r.falta,0) falta, COALESCE(t.livre,0) carros, s.locais
      FROM "Produto" p
      LEFT JOIN s ON s."produtoId" = p.id
      LEFT JOIN r ON r."produtoId" = p.id
      LEFT JOIN t ON t."produtoId" = p.id
     WHERE ${ativo === "todos" ? Prisma.sql`TRUE` : ativo === "sim" ? Prisma.sql`p.ativo` : Prisma.sql`NOT p.ativo`}
       -- produto com variações não tem estoque próprio: aparecem as variações (cor, tamanho…)
       AND NOT EXISTS (SELECT 1 FROM "Produto" f WHERE f."paiId" = p.id) AND (p.gtin = ${termo.trim()} OR ${wherePalavras(termo, [Prisma.sql`p.nome`, Prisma.sql`p.codigo`, Prisma.sql`p.gtin`])})${await sqlDoGrupo("p.lojas")}
     ORDER BY (lower(p.codigo) = ${termo.trim().toLowerCase()} OR p.gtin = ${termo.trim()}) DESC, p.nome
     LIMIT ${limite}`);
  return rows.map((r) => {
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
}
