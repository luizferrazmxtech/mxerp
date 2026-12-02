import type { OrigemDocumento, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { palavras } from "@/lib/compras/sugestoes";

/** NCM com 8 dígitos (o que a emissão exige). */
export const ncmValido = (ncm: string | null | undefined) => (ncm ?? "").replace(/\D/g, "").length === 8;

/** Dados fiscais copiados de um produto parecido. */
const CAMPOS_FISCAIS = {
  ncm: true, cest: true, origem: true, cfopInterno: true, cfopExterno: true, csosn: true, cstIcms: true,
  aliquotaIcms: true, cstPis: true, cstCofins: true, cClassTrib: true, codigoBeneficio: true,
} as const satisfies Prisma.ProdutoSelect;

export type Fiscal = {
  ncm: string; cest: string | null; origem: number; cfopInterno: string | null; cfopExterno: string | null; csosn: string | null;
  cstIcms: string | null; aliquotaIcms: number | null; cstPis: string | null; cstCofins: string | null;
};
export type SugestaoFiscal = Fiscal & {
  /** produto de onde vêm os dados */
  produtoId: string; codigo: string; nome: string;
  /** 0 a 1: quanto o nome se parece */
  parecido: number;
  /** quantos produtos parecidos usam o mesmo NCM */
  usadoEm: number;
};
export type ProdutoSemNcm = { id: string; codigo: string; nome: string; ncm: string | null; sugestoes: SugestaoFiscal[] };

// palavras que não dizem o que é o produto
const VAZIAS = new Set(["PRA", "NA", "NO", "UN", "PC", "KIT", "MT", "MM", "CM"]);

/** Palavras do nome que identificam o produto (as mesmas da sugestão de produto na compra, sem medidas soltas). */
export function palavrasDoNome(nome: string): string[] {
  return palavras(nome).filter((p) => !VAZIAS.has(p));
}

/**
 * Quanto dois nomes se parecem (0 a 1): palavras em comum sobre o total, com peso maior para a primeira
 * palavra (o tipo do produto: "CABO", "CONECTOR", "CAMERA"…) e menor para números soltos (medidas, modelos).
 */
export function semelhanca(a: string, b: string): number {
  const pa = palavrasDoNome(a), pb = palavrasDoNome(b);
  if (!pa.length || !pb.length) return 0;
  const peso = (p: string, i: number) => (i === 0 ? 3 : /^\d+$/.test(p) ? 0.5 : 1);
  const pesoA = new Map(pa.map((p, i) => [p, peso(p, i)]));
  const pesoB = new Map(pb.map((p, i) => [p, peso(p, i)]));
  let comum = 0, total = 0;
  for (const p of new Set([...pa, ...pb])) {
    const w = Math.max(pesoA.get(p) ?? 0, pesoB.get(p) ?? 0);
    total += w;
    if (pesoA.has(p) && pesoB.has(p)) comum += w;
  }
  // tipo diferente ("CABO HDMI" x "CONVERSOR HDMI"): no máximo metade
  const r = comum / total;
  return pa[0] === pb[0] ? r : r / 2;
}

const MINIMO = 0.3;

/**
 * Produtos já cadastrados (que esta empresa enxerga) com NCM válido e nome parecido: até `limite` sugestões,
 * uma por conjunto de dados fiscais, da mais parecida para a menos.
 */
export async function sugerirFiscal(nome: string, excluirId?: string, limite = 3): Promise<SugestaoFiscal[]> {
  const ps = palavrasDoNome(nome).filter((p) => !/^\d+$/.test(p)).slice(0, 8);
  if (!ps.length) return [];
  const candidatos = await prisma.produto.findMany({
    // sem filtro por id/código aqui: consulta "por referência" passaria por cima do filtro de empresa do produto
    where: { ncm: { not: null }, OR: ps.map((p) => ({ nome: { contains: p, mode: "insensitive" as const } })) },
    select: { id: true, codigo: true, nome: true, ativo: true, ...CAMPOS_FISCAIS },
    orderBy: { updatedAt: "desc" },
    take: 500,
  });
  const pontuados = candidatos
    .filter((c) => c.id !== excluirId && c.codigo !== "ITEM-AVULSO" && ncmValido(c.ncm))
    .map((c) => ({ c, s: semelhanca(nome, c.nome) + (c.ativo ? 0.001 : 0) }))
    .filter((x) => x.s >= MINIMO)
    .sort((a, b) => b.s - a.s);
  const porNcm = new Map<string, number>();
  for (const { c } of pontuados) { const n = c.ncm!.replace(/\D/g, ""); porNcm.set(n, (porNcm.get(n) ?? 0) + 1); }
  const vistos = new Set<string>();
  const r: SugestaoFiscal[] = [];
  for (const { c, s } of pontuados) {
    const f: Fiscal = {
      ncm: c.ncm!.replace(/\D/g, ""), cest: c.cest, origem: c.origem, cfopInterno: c.cfopInterno, cfopExterno: c.cfopExterno,
      csosn: c.csosn, cstIcms: c.cstIcms, aliquotaIcms: c.aliquotaIcms == null ? null : Number(c.aliquotaIcms), cstPis: c.cstPis, cstCofins: c.cstCofins,
    };
    const chave = JSON.stringify(f);
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    r.push({ ...f, produtoId: c.id, codigo: c.codigo, nome: c.nome, parecido: Math.min(1, s), usadoEm: porNcm.get(f.ncm) ?? 1 });
    if (r.length >= limite) break;
  }
  return r;
}

/** Produtos da venda ou da OS que impedem a nota por falta de NCM válido, com as sugestões de cada um. */
export async function produtosSemNcm(origemTipo: OrigemDocumento, origemId: string): Promise<ProdutoSemNcm[]> {
  const sel = { descricao: true, produto: { select: { id: true, codigo: true, nome: true, ncm: true } } } as const;
  const itens = origemTipo === "VENDA"
    ? await prisma.vendaItem.findMany({ where: { vendaId: origemId }, select: sel })
    : origemTipo === "OS"
      ? await prisma.osItemProduto.findMany({ where: { osId: origemId }, select: sel })
      : [];
  const sem = new Map<string, { id: string; codigo: string; nome: string; ncm: string | null }>();
  for (const i of itens) if (!i.descricao && !ncmValido(i.produto.ncm)) sem.set(i.produto.id, i.produto);
  return Promise.all([...sem.values()].map(async (p) => ({ ...p, sugestoes: await sugerirFiscal(p.nome, p.id) })));
}

/** Copia os dados fiscais (NCM, CEST, origem, CFOP, CSOSN/CST, alíquota, PIS/COFINS…) de um produto para outro. */
export async function copiarFiscal(destinoId: string, origemId: string) {
  if (destinoId === origemId) throw new Error("Escolha outro produto");
  const de = await prisma.produto.findUnique({ where: { id: origemId }, select: { nome: true, ...CAMPOS_FISCAIS } });
  if (!de) throw new Error("Produto de origem não encontrado");
  if (!ncmValido(de.ncm)) throw new Error(`O produto ${de.nome} também não tem NCM válido`);
  const para = await prisma.produto.findUnique({ where: { id: destinoId }, select: { id: true, nome: true } });
  if (!para) throw new Error("Produto não encontrado");
  const { nome, ...fiscal } = de;
  await prisma.produto.update({ where: { id: destinoId }, data: { ...fiscal, ncm: de.ncm!.replace(/\D/g, "") } });
  return { destino: para.nome, origem: nome, ncm: de.ncm!.replace(/\D/g, "") };
}

/** Grava só o NCM digitado (8 dígitos). */
export async function definirNcm(produtoId: string, ncm: string) {
  const n = ncm.replace(/\D/g, "");
  if (n.length !== 8) throw new Error("O NCM tem 8 dígitos");
  const p = await prisma.produto.update({ where: { id: produtoId }, data: { ncm: n }, select: { nome: true } });
  return { destino: p.nome, ncm: n };
}
