import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { palavras, wherePalavras } from "@/lib/busca/palavras";
import { CODIGO_AVULSO } from "./avulso";
import { situacaoAtivo } from "./ativos";
import { lojaAtualId } from "@/lib/empresa/loja";

export type ParamsLista = Record<string, string | undefined>;

/** Ids da tabela em que toda palavra da busca aparece em alguma das colunas, em qualquer ordem e sem acento (igual à busca da venda). */
export async function idsPorPalavras(tabela: "Produto" | "Servico", q: string, colunas: string[], exato?: string): Promise<string[]> {
  if (!palavras(q).length) return [];
  const cols = colunas.map((c) => Prisma.sql`t.${Prisma.raw(`"${c}"`)}`);
  const ex = exato ? Prisma.sql`t.${Prisma.raw(`"${exato}"`)} = ${q.trim()} OR ` : Prisma.empty;
  const linhas = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT t.id FROM ${Prisma.raw(`"${tabela}"`)} t WHERE ${ex}(${wherePalavras(q, cols)})`);
  return linhas.map((l) => l.id);
}

/** Filtros da lista de produtos (busca simples e avançada do Gestão Click). */
export async function whereProdutos(sp: ParamsLista, opts: { variacoes?: "agrupar" | "separadas" } = {}): Promise<Prisma.ProdutoWhereInput> {
  const and: Prisma.ProdutoWhereInput[] = [{ codigo: { not: CODIGO_AVULSO } }]; // produto de sistema dos itens avulsos
  const cont = (v: string) => ({ contains: v.trim(), mode: "insensitive" as const });
  // "agrupar" (lista de produtos): variações ficam dentro do produto principal e a busca pelo código/código de barras
  // de uma variação acha o principal; "separadas" (estoque/movimentações): mostra as variações e esconde o principal
  const agrupar = opts.variacoes !== "separadas";
  const porIds = (ids: string[]): Prisma.ProdutoWhereInput => (agrupar ? { OR: [{ id: { in: ids } }, { filhos: { some: { id: { in: ids } } } }] } : { id: { in: ids } });
  and.push(agrupar ? { paiId: null } : { filhos: { none: {} } });
  // só os produtos marcados para a empresa atual (ou para todas). O filtro automático do Prisma é pulado quando o
  // where tem código ou id (como o "código ≠ item avulso" acima), e a lista mostrava produtos só de outra empresa.
  const lojaAtual = await lojaAtualId();
  if (lojaAtual) and.push({ OR: [{ lojas: { has: lojaAtual } }, { lojas: { isEmpty: true } }] });
  if (sp.q?.trim()) and.push(porIds(await idsPorPalavras("Produto", sp.q, ["nome", "codigo", "gtin"], "gtin")));
  if (sp.nome?.trim()) and.push(porIds(await idsPorPalavras("Produto", sp.nome, ["nome"])));
  if (sp.codigo) {
    const c: Prisma.ProdutoWhereInput = { OR: [{ codigo: cont(sp.codigo) }, { gtin: sp.codigo.trim() }] };
    and.push(agrupar ? { OR: [c, { filhos: { some: c } }] } : c);
  }
  if (sp.loja) and.push({ OR: [{ lojas: { has: sp.loja } }, { lojas: { isEmpty: true } }] }); // sem loja marcada = todas
  if (sp.grupo) {
    const filhos = await prisma.grupoProduto.findMany({ where: { paiId: sp.grupo }, select: { id: true } });
    and.push({ grupoId: { in: [sp.grupo, ...filhos.map((f) => f.id)] } });
  }
  const ativo = situacaoAtivo(sp.ativo); // padrão: só ativos; inativos só se o usuário escolher
  if (ativo !== "todos") and.push({ ativo: ativo === "sim" });
  if (sp.forn) and.push({ fornecedores: { some: { fornecedorId: sp.forn } } });
  if (sp.sit) {
    const cond = {
      zero: Prisma.sql`COALESCE(s.q, 0) <= 0`,
      positivo: Prisma.sql`COALESCE(s.q, 0) > 0`,
      minimo: Prisma.sql`p."estoqueMinimo" > 0 AND COALESCE(s.q, 0) <= p."estoqueMinimo"`,
      maximo: Prisma.sql`p."estoqueMaximo" IS NOT NULL AND COALESCE(s.q, 0) >= p."estoqueMaximo"`,
    }[sp.sit];
    if (cond) {
      const ids = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT p.id FROM "Produto" p
        LEFT JOIN (SELECT pid "produtoId", SUM(q) q FROM (
          SELECT sa."produtoId" pid, sa.quantidade q FROM "Saldo" sa
          UNION ALL -- o produto com variações soma o estoque delas
          SELECT x."paiId", sa.quantidade FROM "Saldo" sa JOIN "Produto" x ON x.id = sa."produtoId" WHERE x."paiId" IS NOT NULL
        ) z GROUP BY pid) s ON s."produtoId" = p.id
        WHERE p."controlaEstoque" AND ${cond}`);
      and.push({ id: { in: ids.map((x) => x.id) } });
    }
  }
  for (const [k, v] of Object.entries(sp)) {
    if (k.startsWith("ce_") && v) and.push({ camposExtras: { path: [k.slice(3)], string_contains: v } });
  }
  return and.length ? { AND: and } : {};
}

export function ordemProdutos(o?: string): Prisma.ProdutoOrderByWithRelationInput {
  const dir = o?.startsWith("-") ? "desc" : "asc";
  const c = o?.replace(/^-/, "");
  if (c === "codigo") return { codigo: dir };
  if (c === "valor") return { precoVenda: dir };
  if (c === "cadastrado") return { createdAt: dir };
  return { nome: dir };
}

/** Filtros da lista de serviços. */
export async function whereServicos(sp: ParamsLista): Promise<Prisma.ServicoWhereInput> {
  const and: Prisma.ServicoWhereInput[] = [];
  const cont = (v: string) => ({ contains: v.trim(), mode: "insensitive" as const });
  if (sp.q?.trim()) and.push({ id: { in: await idsPorPalavras("Servico", sp.q, ["nome", "codigo"]) } });
  if (sp.nome?.trim()) and.push({ id: { in: await idsPorPalavras("Servico", sp.nome, ["nome"]) } });
  if (sp.codigo) and.push({ codigo: cont(sp.codigo) });
  if (sp.loja) and.push({ OR: [{ lojas: { has: sp.loja } }, { lojas: { isEmpty: true } }] }); // sem loja marcada = todas
  if (sp.ativo === "sim") and.push({ ativo: true });
  if (sp.ativo === "nao") and.push({ ativo: false });
  if (sp.forn) and.push({ fornecedores: { some: { fornecedorId: sp.forn } } });
  return and.length ? { AND: and } : {};
}

export function ordemServicos(o?: string): Prisma.ServicoOrderByWithRelationInput {
  const dir = o?.startsWith("-") ? "desc" : "asc";
  const c = o?.replace(/^-/, "");
  if (c === "codigo") return { codigo: dir };
  if (c === "custo") return { custo: dir };
  if (c === "valor") return { preco: dir };
  return { nome: dir };
}
