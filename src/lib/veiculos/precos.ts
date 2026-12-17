import { prisma } from "@/lib/db";
import { lojaAtualId } from "@/lib/empresa/loja";
import { tabelasPorForma, type TabelasPorForma } from "@/lib/itens/precoForma";
import { SEGMENTO_VEICULOS } from "./tipos";

/**
 * Loja atual, exigindo que seja uma loja de veículos (Empresa.segmento). Sem empresa no contexto (banco sem empresa
 * cadastrada, scripts) não barra.
 */
export async function lojaDeVeiculos(): Promise<string | null> {
  const id = await lojaAtualId();
  if (!id) return null;
  const e = await prisma.empresa.findUnique({ where: { id }, select: { segmento: true } });
  if (e?.segmento !== SEGMENTO_VEICULOS) throw new Error("Esta empresa não é uma loja de veículos. Troque de empresa no topo do menu ou marque a personalização em Configurações › Empresas.");
  return id;
}

/** O registro é da loja atual? (consulta por id não passa pelo filtro de loja) */
export async function daLojaAtual<T extends { empresaId: string | null }>(r: T | null): Promise<T | null> {
  if (!r) return null;
  const loja = await lojaAtualId();
  return loja && r.empresaId && r.empresaId !== loja ? null : r;
}

/**
 * Das tabelas de valor de venda, só as que valem na loja atual (tabela sem loja marcada vale em todas). `usadas` são
 * as tabelas dos itens de um documento já gravado: continuam na lista para o item não perder a tabela ao editar.
 */
export async function tabelasDaLoja<T extends { id: string; lojas: string[] }>(tipos: T[], usadas: (string | null | undefined)[] = []): Promise<T[]> {
  const loja = await lojaAtualId();
  return tipos.filter((t) => !loja || !t.lojas.length || t.lojas.includes(loja) || usadas.includes(t.id));
}

/** Tabelas de valor de venda marcadas como "à vista" e "parcelado" que valem na loja atual. */
export async function tabelasDeUso() {
  const loja = await lojaAtualId();
  const tipos = await prisma.tipoValor.findMany({ where: { uso: { in: ["AVISTA", "PARCELADO"] } }, orderBy: [{ padrao: "desc" }, { nome: "asc" }], select: { id: true, nome: true, uso: true, lojas: true } });
  const vale = tipos.filter((t) => !loja || !t.lojas.length || t.lojas.includes(loja));
  return { avista: vale.find((t) => t.uso === "AVISTA") ?? null, parcelado: vale.find((t) => t.uso === "PARCELADO") ?? null };
}

/**
 * As tabelas "à vista" e "parcelado" que a forma de pagamento escolhe na loja atual, mais as tabelas marcadas para
 * aceitar só as formas com preço à vista (null = a loja não usa nada disso).
 */
export async function tabelasDaForma(): Promise<TabelasPorForma | null> {
  const [uso, padrao, restritas] = await Promise.all([
    tabelasDeUso(),
    prisma.tipoValor.findFirst({ orderBy: [{ padrao: "desc" }, { nome: "asc" }], select: { id: true } }),
    prisma.tipoValor.findMany({ where: { soAVista: true }, select: { id: true, lojas: true } }).then((l) => tabelasDaLoja(l)),
  ]);
  return tabelasPorForma({ avista: uso.avista?.id ?? null, parcelado: uso.parcelado?.id ?? null }, padrao?.id ?? null, restritas.map((t) => t.id));
}

export type PrecosProduto = { avista: number | null; parcelado: number | null };

/** Preço à vista e parcelado de cada produto (null = o produto não tem valor nessa tabela). */
export async function precosDosProdutos(ids: string[], tabelas?: Awaited<ReturnType<typeof tabelasDeUso>>) {
  const mapa = new Map<string, PrecosProduto>();
  const t = tabelas ?? (await tabelasDeUso());
  const tipos = [t.avista?.id, t.parcelado?.id].filter((x): x is string => !!x);
  if (!ids.length || !tipos.length) return mapa;
  const valores = await prisma.produtoValor.findMany({ where: { produtoId: { in: ids }, tipoValorId: { in: tipos }, ativo: true }, select: { produtoId: true, tipoValorId: true, valor: true } });
  for (const v of valores) {
    if (Number(v.valor) <= 0) continue; // linha da tabela ainda sem preço digitado
    const p = mapa.get(v.produtoId) ?? { avista: null, parcelado: null };
    if (v.tipoValorId === t.avista?.id) p.avista = Number(v.valor); else p.parcelado = Number(v.valor);
    mapa.set(v.produtoId, p);
  }
  return mapa;
}

/**
 * Os dois preços de um produto. À vista: o da tabela "à vista" ou, sem ela, o preço padrão. Parcelado: o da tabela
 * "parcelado"; se a loja só tem tabela à vista, o parcelado é o preço padrão. null = sem preço parcelado.
 */
export function doisPrecos(padrao: number, p: PrecosProduto | undefined, t: Awaited<ReturnType<typeof tabelasDeUso>>) {
  return { avista: p?.avista ?? padrao, parcelado: t.parcelado ? p?.parcelado ?? null : t.avista ? padrao : null };
}
