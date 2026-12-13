import type { IntegracaoMarketplace } from "@prisma/client";
import { prisma } from "@/lib/db";
import { cm } from "@/lib/frete/melhorEnvio";
import { mesAtual, mesAnterior, soDigitos } from "@/lib/fiscal/impostos";
import { ClienteML, integracaoML } from "./mercadolivre";
import { calcularCustos, FRETE_GRATIS_A_PARTIR, type Custos, type ParamCustos } from "./custosCalc";

export { calcularCustos, type Custos, type ParamCustos };

/**
 * Custos de vender no Mercado Livre, pela API (os números mudam com a categoria, o tipo de anúncio e o preço):
 *  - tarifa de venda: /sites/MLB/listing_prices (comissão % + custo fixo por unidade dos itens baratos);
 *  - frete pago pelo vendedor: /users/{id}/shipping_options/free (só a partir de R$ 79, quando o frete grátis é obrigatório);
 *  - imposto: o % da tela de configuração ou, vazio, a alíquota do Simples da empresa do Mercado Livre (Fiscal › Impostos);
 *  - embalagem (R$ por pedido) e outros custos (% da venda) da configuração.
 */

const SITE = "MLB";
const arred = (v: number) => Math.round(v * 100) / 100;

export type Tarifa = { pct: number; fixa: number; total: number };

type ListingPrice = { listing_type_id?: string; sale_fee_amount?: number; sale_fee_details?: { fixed_fee?: number; percentage_fee?: number; gross_amount?: number } };

/** Comissão do Mercado Livre para o preço, a categoria e o tipo de anúncio (Clássico gold_special, Premium gold_pro). */
export async function tarifaML(ml: ClienteML, preco: number, tipo: string, categoriaId?: string | null): Promise<Tarifa> {
  const q = new URLSearchParams({ price: preco.toFixed(2), listing_type_id: tipo, currency_id: "BRL", ...(categoriaId ? { category_id: categoriaId } : {}) });
  const r = await ml.get<ListingPrice | ListingPrice[]>(`/sites/${SITE}/listing_prices?${q}`);
  const lp = (Array.isArray(r) ? r.find((x) => x.listing_type_id === tipo) ?? r[0] : r) ?? {};
  const total = Number(lp.sale_fee_amount ?? 0);
  const pct = Number(lp.sale_fee_details?.percentage_fee ?? 0);
  // no MLB o custo fixo nem sempre vem separado: o que passa da porcentagem é o fixo
  const fixa = Number(lp.sale_fee_details?.fixed_fee ?? 0) || Math.max(0, arred(total - (preco * pct) / 100));
  return { pct, fixa, total: arred(total) };
}

export type Medidas = { altura: number; largura: number; comprimento: number; pesoG: number };

export function medidasDoProduto(p: { peso: unknown; pesoBruto: unknown; altura: unknown; largura: unknown; comprimento: unknown }): Medidas | null {
  const peso = Number(p.pesoBruto ?? 0) || Number(p.peso ?? 0);
  const m = { altura: cm(Number(p.altura ?? 0)), largura: cm(Number(p.largura ?? 0)), comprimento: cm(Number(p.comprimento ?? 0)), pesoG: Math.round(peso * 1000) };
  return m.altura && m.largura && m.comprimento && m.pesoG ? m : null;
}

/**
 * Frete que o vendedor paga por unidade. Abaixo de R$ 79 o comprador paga o frete (0 para o vendedor).
 * Com o anúncio publicado, a cotação é pelo próprio anúncio; antes disso, pelas medidas do cadastro do produto.
 */
export async function freteML(ml: ClienteML, a: { preco: number; tipo: string; itemId?: string | null; medidas?: Medidas | null; freteGratis?: boolean | null }): Promise<number | null> {
  if (a.preco < FRETE_GRATIS_A_PARTIR && !a.freteGratis) return 0;
  if (!ml.contaId) return null;
  const q = new URLSearchParams({ item_price: a.preco.toFixed(2), listing_type_id: a.tipo, mode: "me2", condition: "new", logistic_type: "drop_off", verbose: "true", free_shipping: "true" });
  if (a.itemId) q.set("item_id", a.itemId);
  else if (a.medidas) q.set("dimensions", `${Math.ceil(a.medidas.altura)}x${Math.ceil(a.medidas.largura)}x${Math.ceil(a.medidas.comprimento)},${a.medidas.pesoG}`);
  else return null;
  const r = await ml.chamar(`/users/${ml.contaId}/shipping_options/free?${q}`);
  if (r.status !== 200) return null;
  try {
    const j = JSON.parse(r.corpo) as { coverage?: { all_country?: { list_cost?: number } } };
    const v = j.coverage?.all_country?.list_cost;
    return v == null ? null : arred(Number(v));
  } catch { return null; }
}

/** % de imposto sobre a venda: o da configuração ou a alíquota do Simples da empresa (mês atual, senão o anterior). */
export async function impostoPct(r: IntegracaoMarketplace | null): Promise<{ pct: number; origem: string }> {
  if (r?.impostoPct != null) return { pct: Number(r.impostoPct), origem: r.id === "SHOPEE" ? "configuração da Shopee" : "configuração do Mercado Livre" };
  const empresa = r?.empresaId ? await prisma.empresa.findUnique({ where: { id: r.empresaId }, select: { id: true, cnae: true } }) : await prisma.empresa.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true, cnae: true } });
  if (!empresa) return { pct: 0, origem: "sem empresa" };
  for (const comp of [mesAtual(), mesAnterior(mesAtual())]) {
    const lista = await prisma.aliquotaSimples.findMany({ where: { empresaId: empresa.id, competencia: comp } });
    const a = lista.find((x) => soDigitos(x.cnae) && soDigitos(x.cnae) === soDigitos(empresa.cnae)) ?? lista.find((x) => x.cnae === "*") ?? lista[0];
    if (a) return { pct: Number(a.aliquota), origem: `Simples ${comp.slice(5)}/${comp.slice(0, 4)}` };
  }
  return { pct: 0, origem: "sem alíquota cadastrada" };
}

export type Simulacao = Custos & { tarifaPct: number; tarifaFixa: number; impostoOrigem: string; freteDesconhecido: boolean };

/** Monta o quadro de custos de um preço: busca tarifa e frete na API e junta com custo, imposto e embalagem. */
export async function simularPreco(ml: ClienteML, a: { preco: number; custo: number; tipo: string; categoriaId?: string | null; itemId?: string | null; medidas?: Medidas | null; freteGratis?: boolean | null }): Promise<Simulacao> {
  const r = await integracaoML();
  const [t, frete, imp] = await Promise.all([
    tarifaML(ml, a.preco, a.tipo, a.categoriaId),
    freteML(ml, { preco: a.preco, tipo: a.tipo, itemId: a.itemId, medidas: a.medidas, freteGratis: a.freteGratis }),
    impostoPct(r),
  ]);
  const c = calcularCustos({
    preco: a.preco, custo: a.custo, tarifaPct: t.pct, tarifaFixa: t.fixa, frete: frete ?? 0, impostoPct: imp.pct,
    embalagem: Number(r?.embalagemCusto ?? 0), outrosPct: Number(r?.outrosCustosPct ?? 0),
  });
  return { ...c, tarifaPct: t.pct, tarifaFixa: t.fixa, impostoOrigem: imp.origem, freteDesconhecido: frete == null };
}

/**
 * Preço para chegar na margem desejada (lucro ÷ preço). A tarifa e o frete mudam com o preço (faixas do custo fixo e
 * frete grátis a partir de R$ 79), então calcula, consulta a API no preço achado e refaz, até estabilizar.
 */
export async function precoParaMargem(ml: ClienteML, a: { custo: number; margemPct: number; tipo: string; categoriaId?: string | null; itemId?: string | null; medidas?: Medidas | null; precoInicial: number }) {
  let preco = Math.max(1, a.precoInicial);
  let sim = await simularPreco(ml, { ...a, preco });
  for (let i = 0; i < 5; i++) {
    const varPct = (sim.tarifaPct + sim.impostoPct + sim.outrosPct + a.margemPct) / 100;
    if (varPct >= 0.95) break;
    const novo = arred((a.custo + sim.tarifaFixa + sim.frete + sim.embalagem) / (1 - varPct));
    if (Math.abs(novo - preco) < 0.05) break;
    preco = novo;
    sim = await simularPreco(ml, { ...a, preco });
  }
  // arredonda para ,90 para cima, como se vende
  const bonito = Math.floor(preco) + 0.9 >= preco ? Math.floor(preco) + 0.9 : Math.floor(preco) + 1.9;
  return { preco: arred(bonito), simulacao: await simularPreco(ml, { ...a, preco: arred(bonito) }) };
}

/** Custo unitário do produto no MXERP (o da ficha; a variação sem custo usa o do pai). */
export async function custoDoProduto(produtoId: string) {
  const p = await prisma.produto.findUnique({ where: { id: produtoId }, select: { custo: true, pai: { select: { custo: true } } } });
  return Number(p?.custo ?? 0) || Number(p?.pai?.custo ?? 0);
}
