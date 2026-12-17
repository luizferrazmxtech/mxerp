import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

/** De onde vem o valor: "CUSTO" (custo final + lucro da própria tabela) ou o id de outra tabela, com acréscimo/desconto em %. */
export type OpcaoPreencher = { base: string; percentual: number; soVazios: boolean };

/**
 * Preenche de uma vez o valor de todos os produtos numa tabela de valor de venda (ex.: tabela "Parcelado" nova =
 * "Varejo" + 8%, ou "À vista" = "Varejo" − 5%). Uma tabela recém-criada nasce vazia e, sem isto, o valor teria de
 * ser digitado produto a produto. Com `soVazios`, quem já tem valor na tabela fica como está.
 * Uma consulta só (são milhares de produtos); cada mudança entra no histórico de valores do produto.
 */
export async function preencherTabela(tipoValorId: string, op: OpcaoPreencher, usuarioId: string | null): Promise<number> {
  const alvo = await prisma.tipoValor.findUniqueOrThrow({ where: { id: tipoValorId } });
  const porCusto = op.base === "CUSTO";
  const base = porCusto ? null : await prisma.tipoValor.findUnique({ where: { id: op.base } });
  if (!porCusto && (!base || base.id === alvo.id)) throw new Error("Escolha a tabela de onde vêm os valores");
  const fator = porCusto ? 1 + Number(alvo.lucro) / 100 : 1 + op.percentual / 100;
  if (!(fator > 0) || !Number.isFinite(fator)) throw new Error("Percentual inválido: o valor ficaria zerado ou negativo");
  const custoFinal = Prisma.sql`(p.custo + p."despesasAcessorias" + p."outrasDespesas")`;
  // produto sem linha na tabela padrão (criado por OS, nota de entrada…) vale pelo preço de venda dele
  const origem = porCusto ? custoFinal : Prisma.sql`COALESCE(NULLIF(b.valor, 0), ${base!.padrao ? Prisma.sql`p."precoVenda"` : Prisma.sql`0`})`;
  const juntaBase = porCusto ? Prisma.empty : Prisma.sql`LEFT JOIN "ProdutoValor" b ON b."produtoId" = p.id AND b."tipoValorId" = ${base!.id} AND b.ativo`;
  // tabela só de algumas empresas: só os produtos disponíveis nelas (produto sem empresa marcada vale em todas)
  const daTabela = alvo.lojas.length ? Prisma.sql`(cardinality(p.lojas) = 0 OR p.lojas && ${alvo.lojas}::text[])` : Prisma.sql`TRUE`;
  const r = await prisma.$queryRaw<{ n: bigint }[]>(Prisma.sql`
    WITH calc AS (
      SELECT p.id AS pid, ROUND((${origem} * ${fator}::float8)::numeric, 2) AS novo, COALESCE(a.valor, 0) AS anterior, ${custoFinal} AS cf
        FROM "Produto" p ${juntaBase}
        LEFT JOIN "ProdutoValor" a ON a."produtoId" = p.id AND a."tipoValorId" = ${alvo.id}
       WHERE ${daTabela}
    ), muda AS (
      SELECT * FROM calc WHERE novo > 0 AND novo <> anterior ${op.soVazios ? Prisma.sql`AND anterior = 0` : Prisma.empty}
    ), grava AS (
      INSERT INTO "ProdutoValor" (id, "produtoId", "tipoValorId", valor, "lucroUtilizado", ativo)
      SELECT gen_random_uuid()::text, pid, ${alvo.id}, novo, CASE WHEN cf > 0 THEN LEAST(9999999999, ROUND((novo - cf) / cf * 100, 2)) ELSE 0 END, true FROM muda
      ON CONFLICT ("produtoId", "tipoValorId") DO UPDATE SET valor = EXCLUDED.valor, "lucroUtilizado" = EXCLUDED."lucroUtilizado"
      RETURNING "produtoId"
    ), hist AS (
      INSERT INTO "HistoricoValor" (id, "produtoId", campo, anterior, novo, "usuarioId", "createdAt")
      SELECT gen_random_uuid()::text, pid, ${alvo.nome}, anterior, novo, ${usuarioId}::text, now() FROM muda
    )
    SELECT count(*) AS n FROM grava`);
  // a tabela padrão é o preço de venda do produto
  if (alvo.padrao) await prisma.$executeRaw`UPDATE "Produto" p SET "precoVenda" = v.valor FROM "ProdutoValor" v WHERE v."produtoId" = p.id AND v."tipoValorId" = ${alvo.id} AND v.valor > 0`;
  return Number(r[0]?.n ?? 0);
}

/** Quantos produtos ativos existem e quantos já têm valor na tabela (para a tela dizer o que falta preencher). */
export async function situacaoDaTabela(tipoValorId: string) {
  const t = await prisma.tipoValor.findUnique({ where: { id: tipoValorId }, select: { lojas: true } });
  const daTabela: Prisma.ProdutoWhereInput = t?.lojas.length ? { OR: [{ lojas: { isEmpty: true } }, { lojas: { hasSome: t.lojas } }] } : {};
  const [produtos, comValor] = await Promise.all([
    prisma.produto.count({ where: { ativo: true, ...daTabela } }),
    prisma.produtoValor.count({ where: { tipoValorId, valor: { gt: 0 }, produto: { ativo: true, ...daTabela } } }),
  ]);
  return { produtos, comValor };
}
