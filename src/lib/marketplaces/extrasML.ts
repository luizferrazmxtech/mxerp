import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { naLoja } from "@/lib/empresa/loja";
import type { TransporteWhatsapp } from "@/lib/whatsapp/mxchat";
import { ClienteML, MercadoLivreError, integracaoML, type DepsML } from "./mercadolivre";
import { custoDoProduto, freteML, impostoPct, tarifaML } from "./custosML";
import { adsPorUnidade, calcularCustos } from "./custosCalc";
import { avisarML } from "./atendimentoML";
import { CANAL_ML, NAO_ENCERRADO } from "./tipos";

/**
 * Extras do Mercado Livre:
 *  - Mercado Ads (Product Ads): gasto, cliques e vendas de cada anúncio nos últimos 30 dias (entra na margem);
 *  - promoções: em quais cada anúncio pode entrar, com a margem no preço promocional; entrar/sair só pela tela;
 *  - reputação da conta (termômetro, MercadoLíder, reclamações, atrasos, cancelamentos);
 *  - alerta diário no WhatsApp com o que mudou para pior na análise do dia.
 */

const D = (v: number) => new Prisma.Decimal(v.toFixed(2));
const diaIso = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

// ---------- Mercado Ads

type AdsItem = { item_id: string; metrics?: { clicks?: number; cost?: number; acos?: number; direct_amount?: number; total_amount?: number; units_quantity?: number } };

/** Gasto do Mercado Ads por anúncio, 30 dias. Conta sem Ads (ou aplicativo sem permissão): não faz nada. */
export async function sincronizarAdsML(ml: ClienteML, agora = new Date()) {
  let r = await integracaoML();
  if (!r?.adsAdvertiserId) {
    const a = await ml.chamar("/advertising/advertisers?product_id=PADS", undefined, { "Api-Version": "1" });
    if (a.status !== 200) return { anuncios: 0, semAds: true };
    const lista = (JSON.parse(a.corpo) as { advertisers?: { advertiser_id: number | string; site_id?: string }[] }).advertisers ?? [];
    const adv = lista.find((x) => x.site_id === "MLB") ?? lista[0];
    if (!adv) return { anuncios: 0, semAds: true };
    r = await prisma.integracaoMarketplace.update({ where: { id: CANAL_ML }, data: { adsAdvertiserId: String(adv.advertiser_id) } });
  }
  const de = diaIso(new Date(agora.getTime() - 30 * 86400_000)), ate = diaIso(agora);
  const vistos = new Set<string>();
  for (let offset = 0; offset < 2000; offset += 100) {
    const q = new URLSearchParams({ limit: "100", offset: String(offset), date_from: de, date_to: ate, metrics: "clicks,prints,cost,acos,direct_amount,units_quantity" });
    const resp = await ml.chamar(`/advertising/advertisers/${r!.adsAdvertiserId}/product_ads/items?${q}`, undefined, { "api-version": "2" });
    if (resp.status !== 200) break;
    const j = JSON.parse(resp.corpo) as { results?: AdsItem[]; paging?: { total?: number } };
    for (const x of j.results ?? []) {
      vistos.add(x.item_id);
      const m = x.metrics ?? {};
      await prisma.anuncioMarketplace.updateMany({
        where: { canal: CANAL_ML, anuncioId: x.item_id },
        data: { adsCusto30: D(Number(m.cost ?? 0)), adsCliques30: Math.round(Number(m.clicks ?? 0)), adsUnidades30: Math.round(Number(m.units_quantity ?? 0)), adsReceita30: D(Number(m.direct_amount ?? 0)), adsAcos: m.acos != null ? D(Number(m.acos)) : null },
      });
    }
    if (!j.results?.length || offset + 100 >= Number(j.paging?.total ?? 0)) break;
  }
  // anúncio que saiu do Ads deixa de ter custo
  if (vistos.size) await prisma.anuncioMarketplace.updateMany({ where: { canal: CANAL_ML, adsCusto30: { not: null }, anuncioId: { notIn: [...vistos] } }, data: { adsCusto30: null, adsCliques30: null, adsUnidades30: null, adsReceita30: null, adsAcos: null } });
  return { anuncios: vistos.size, semAds: false };
}

// ---------- promoções

type PromoML = { id: string; type: string; status?: string; name?: string; start_date?: string; finish_date?: string };
type PromoItemML = { id: string; status?: string; price?: number; original_price?: number; min_discounted_price?: number; max_discounted_price?: number; suggested_discounted_price?: number; meli_percentage?: number; seller_percentage?: number };

/** Tipos em que o vendedor informa o preço ao entrar; nos outros o Mercado Livre define o preço. */
export const COM_PRECO = new Set(["DEAL", "SELLER_CAMPAIGN", "DOD", "LIGHTNING", "PRICE_DISCOUNT", "VOLUME"]);
export const TIPOS_PROMOCAO: Record<string, string> = {
  DEAL: "Campanha tradicional", MARKETPLACE_CAMPAIGN: "Campanha com ajuda do ML", SMART: "Campanha co-participada", DOD: "Oferta do dia", LIGHTNING: "Oferta relâmpago",
  PRICE_DISCOUNT: "Desconto individual", SELLER_CAMPAIGN: "Campanha do vendedor", PRICE_MATCHING: "Preço competitivo", VOLUME: "Desconto por volume", PRE_NEGOTIATED: "Pré-acordada", UNHEALTHY_STOCK: "Estoque parado (Full)",
};

type AnuncioPromo = { anuncioId: string; produtoId: string | null; tipoAnuncio: string | null; categoriaId: string | null; freteGratis: boolean | null; adsCusto30: Prisma.Decimal | null; vendas30: number | null };

/** Margem do anúncio vendido pelo preço da promoção: tarifa e frete do ML nesse preço, Ads, e a parte do desconto que o ML paga. */
async function margemNaPromocao(ml: ClienteML, r: Awaited<ReturnType<typeof integracaoML>>, impPct: number, a: AnuncioPromo, promo: number, original: number, meliPct: number) {
  const tipo = a.tipoAnuncio ?? r?.tipoAnuncioPadrao ?? "gold_special";
  const t = await tarifaML(ml, promo, tipo, a.categoriaId);
  const frete = await freteML(ml, { preco: promo, tipo, itemId: a.anuncioId, freteGratis: a.freteGratis });
  return calcularCustos({
    preco: promo, custo: await custoDoProduto(a.produtoId!), tarifaPct: t.pct, tarifaFixa: t.fixa, frete: frete ?? 0, impostoPct: impPct, embalagem: Number(r?.embalagemCusto ?? 0), outrosPct: Number(r?.outrosCustosPct ?? 0),
    ads: adsPorUnidade(Number(a.adsCusto30 ?? 0), a.vendas30), ajudaML: meliPct ? (original * meliPct) / 100 : 0,
  });
}

/** Simulação da margem para um preço digitado na tela, antes de confirmar a entrada na promoção. */
export async function simularPromocaoML(id: string, preco: number, deps: DepsML = {}) {
  const p = await prisma.promocaoMarketplace.findUniqueOrThrow({ where: { id } });
  const r = await integracaoML();
  const a = await prisma.anuncioMarketplace.findFirst({ where: { canal: CANAL_ML, anuncioId: p.anuncioId, ...NAO_ENCERRADO }, orderBy: { variacaoId: "asc" } });
  if (!a?.produtoId) return null;
  if (!(preco > 0)) throw new MercadoLivreError("Informe o preço da promoção");
  const ml = await ClienteML.criar(deps);
  const c = await margemNaPromocao(ml, r, (await impostoPct(r)).pct, a, preco, Number(p.precoOriginal ?? a.preco ?? 0), Number(p.meliPct ?? 0));
  return { margemPct: c.margemPct, lucro: c.lucro, margemMinima: Number(r?.margemMinimaPct ?? 10) };
}

export async function sincronizarPromocoesML(ml: ClienteML) {
  const r = await integracaoML();
  const lista = await ml.chamar(`/seller-promotions/users/${ml.contaId}?app_version=v2`);
  if (lista.status !== 200) return { promocoes: 0, itens: 0 };
  const promos = ((JSON.parse(lista.corpo) as { results?: PromoML[] }).results ?? []).filter((p) => !p.status || ["started", "pending"].includes(p.status));
  const imp = await impostoPct(r);
  await prisma.promocaoMarketplace.updateMany({ where: { canal: CANAL_ML }, data: { visto: false } });
  let itens = 0;
  for (const p of promos) {
    for (const st of ["candidate", "started"]) {
      const resp = await ml.chamar(`/seller-promotions/promotions/${p.id}/items?promotion_type=${p.type}&status=${st}&app_version=v2&limit=50`);
      if (resp.status !== 200) continue;
      for (const it of (JSON.parse(resp.corpo) as { results?: PromoItemML[] }).results ?? []) {
        const a = await prisma.anuncioMarketplace.findFirst({ where: { canal: CANAL_ML, anuncioId: it.id, ...NAO_ENCERRADO }, orderBy: { variacaoId: "asc" } });
        if (!a) continue;
        const original = Number(it.original_price ?? a.preco ?? 0);
        const promo = Number((st === "started" ? it.price : null) ?? it.suggested_discounted_price ?? it.price ?? it.max_discounted_price ?? 0);
        const m = promo > 0 && a.produtoId ? await margemNaPromocao(ml, r, imp.pct, a, promo, original, Number(it.meli_percentage ?? 0)) : null;
        const margemPct = m?.margemPct ?? null, lucro = m?.lucro ?? null;
        const dados = {
          tipo: p.type, nome: p.name ?? null, inicio: p.start_date ? new Date(p.start_date) : null, fim: p.finish_date ? new Date(p.finish_date) : null, status: it.status ?? st,
          precoOriginal: original ? D(original) : null, precoPromo: promo ? D(promo) : null, precoMin: it.min_discounted_price ? D(Number(it.min_discounted_price)) : null, precoMax: it.max_discounted_price ? D(Number(it.max_discounted_price)) : null,
          meliPct: it.meli_percentage != null ? D(Number(it.meli_percentage)) : null, margemPct: margemPct != null ? D(margemPct) : null, lucro: lucro != null ? D(lucro) : null, visto: true, erro: null,
        };
        await prisma.promocaoMarketplace.upsert({ where: { canal_promocaoId_anuncioId: { canal: CANAL_ML, promocaoId: p.id, anuncioId: it.id } }, create: { canal: CANAL_ML, promocaoId: p.id, anuncioId: it.id, ...dados }, update: dados });
        itens++;
      }
    }
  }
  await prisma.promocaoMarketplace.deleteMany({ where: { canal: CANAL_ML, visto: false } });
  return { promocoes: promos.length, itens };
}

/** Entra na promoção (com o preço, nos tipos em que o vendedor escolhe) ou sai dela. Chamado só pela tela, depois da confirmação. */
export async function participarPromocaoML(id: string, entrar: boolean, preco: number | null, deps: DepsML = {}) {
  const p = await prisma.promocaoMarketplace.findUniqueOrThrow({ where: { id } });
  const ml = await ClienteML.criar(deps);
  try {
    if (entrar) {
      const valor = preco ?? Number(p.precoPromo ?? 0);
      if (COM_PRECO.has(p.tipo)) {
        if (!(valor > 0)) throw new MercadoLivreError("Informe o preço da promoção");
        if (p.precoMin && valor < Number(p.precoMin)) throw new MercadoLivreError(`O preço mínimo desta promoção é ${reais(Number(p.precoMin))}`);
        if (p.precoMax && valor > Number(p.precoMax)) throw new MercadoLivreError(`O preço máximo desta promoção é ${reais(Number(p.precoMax))}`);
      }
      await ml.enviarOk("POST", `/seller-promotions/items/${p.anuncioId}?app_version=v2`, { promotion_id: p.promocaoId, promotion_type: p.tipo, ...(COM_PRECO.has(p.tipo) ? { deal_price: valor } : {}) });
      await prisma.promocaoMarketplace.update({ where: { id }, data: { status: "started", erro: null, ...(COM_PRECO.has(p.tipo) ? { precoPromo: D(valor) } : {}) } });
    } else {
      await ml.enviarOk("DELETE", `/seller-promotions/items/${p.anuncioId}?promotion_type=${p.tipo}&promotion_id=${p.promocaoId}&app_version=v2`, null);
      await prisma.promocaoMarketplace.update({ where: { id }, data: { status: "candidate", erro: null } });
    }
  } catch (e) {
    await prisma.promocaoMarketplace.update({ where: { id }, data: { erro: e instanceof Error ? e.message : String(e) } });
    throw e;
  }
}

// ---------- reputação

export type Reputacao = {
  level_id?: string | null; power_seller_status?: string | null;
  transactions?: { total?: number; completed?: number; canceled?: number; period?: string; ratings?: { positive?: number; negative?: number; neutral?: number } };
  metrics?: Record<string, { rate?: number; value?: number; period?: string; excluded?: { real_rate?: number; real_value?: number } }>;
};

export async function sincronizarReputacaoML(ml: ClienteML) {
  const u = await ml.get<{ seller_reputation?: Reputacao }>(`/users/${ml.contaId}`);
  await prisma.integracaoMarketplace.update({ where: { id: CANAL_ML }, data: { reputacao: (u.seller_reputation ?? {}) as Prisma.InputJsonValue, reputacaoEm: new Date() } });
  return u.seller_reputation ?? {};
}

// ---------- alerta diário

export type Mudanca = { anuncioId: string; titulo: string; tipo: "PREJUIZO" | "CATALOGO" | "ESTOQUE"; detalhe: string };

/**
 * Resumo do dia no WhatsApp: anúncios que viraram prejuízo, perderam o catálogo ou zeraram o estoque na análise de
 * hoje, mais o que está parado esperando alguém (perguntas, reclamações, sugestões de preço). Uma vez por dia; dia
 * sem novidade não manda nada.
 */
export async function alertaDiarioML(mudancas: Mudanca[], deps: { whatsapp?: TransporteWhatsapp; agora?: Date; forcar?: boolean } = {}) {
  const r = await integracaoML();
  if (!r?.avisoDiario || !r.avisoNumeros.length) return { enviado: 0, motivo: "aviso diário desligado ou sem número" };
  const hoje = diaIso(deps.agora ?? new Date());
  if (r.ultimoAlertaDia === hoje && !deps.forcar) return { enviado: 0, motivo: "já enviado hoje" };
  const [perguntas, reclamacoes, sugestoes] = await Promise.all([
    prisma.perguntaMarketplace.count({ where: { canal: CANAL_ML, status: "UNANSWERED" } }),
    prisma.reclamacaoMarketplace.count({ where: { canal: CANAL_ML, acao: "PENDENTE", OR: [{ status: "opened" }, { beneficiado: { contains: "complainant" } }] } }),
    prisma.anuncioMarketplace.count({ where: { canal: CANAL_ML, precoSugerido: { not: null }, status: "active" } }),
  ]);
  const grupo = (tipo: Mudanca["tipo"], titulo: string) => {
    const l = mudancas.filter((m) => m.tipo === tipo);
    return l.length ? ["", `*${titulo} (${l.length}):*`, ...l.slice(0, 8).map((m) => `• ${m.titulo.slice(0, 45)}: ${m.detalhe}`), ...(l.length > 8 ? [`… e mais ${l.length - 8}`] : [])] : [];
  };
  const pend = [perguntas && `${perguntas} pergunta(s) sem resposta`, reclamacoes && `${reclamacoes} reclamação(ões) para ver`, sugestoes && `${sugestoes} sugestão(ões) de preço para confirmar`].filter(Boolean);
  if (!mudancas.length && !pend.length) {
    await prisma.integracaoMarketplace.update({ where: { id: CANAL_ML }, data: { ultimoAlertaDia: hoje } });
    return { enviado: 0, motivo: "nada a avisar" };
  }
  const texto = [
    "*Mercado Livre: resumo do dia*",
    ...grupo("PREJUIZO", "Viraram prejuízo"), ...grupo("CATALOGO", "Perderam o catálogo"), ...grupo("ESTOQUE", "Estoque zerado"),
    ...(pend.length ? ["", `Esperando você: ${pend.join(", ")}.`] : []),
    "", "Veja em Vendas › Marketplaces › Anúncios.",
  ].join("\n");
  const n = await avisarML(texto, deps);
  if (n) await prisma.integracaoMarketplace.update({ where: { id: CANAL_ML }, data: { ultimoAlertaDia: hoje } });
  return { enviado: n };
}

// ---------- rotina diária dos extras

/** Ads, promoções e reputação, depois da análise dos anúncios. Cada parte falha sozinha (conta sem Ads, sem promoção…). */
export async function sincronizarExtrasML(deps: DepsML = {}) {
  const r = await integracaoML();
  if (!r?.refreshTokenCifrado) throw new MercadoLivreError("O Mercado Livre não está conectado");
  return naLoja(r.empresaId, async () => {
    const ml = await ClienteML.criar(deps);
    const erros: string[] = [];
    const tentar = async <T>(nome: string, fn: () => Promise<T>) => { try { return await fn(); } catch (e) { erros.push(`${nome}: ${e instanceof Error ? e.message : String(e)}`); return null; } };
    const ads = await tentar("Mercado Ads", () => sincronizarAdsML(ml, deps.agora));
    const promocoes = await tentar("promoções", () => sincronizarPromocoesML(ml));
    await tentar("reputação", () => sincronizarReputacaoML(ml));
    return { ads, promocoes, erros };
  });
}

/**
 * Rotina de uma vez por dia (agendador): traz os anúncios, o gasto do Ads (entra na margem), analisa, atualiza
 * promoções e reputação e manda o alerta do dia no WhatsApp.
 */
export async function rotinaDiariaML(deps: DepsML & { whatsapp?: TransporteWhatsapp } = {}) {
  const r = await integracaoML();
  if (!r?.refreshTokenCifrado || !r.ativo) return { ignorado: "Mercado Livre não conectado" };
  const { importarAnunciosML, analisarAnunciosML } = await import("./anunciosML");
  return naLoja(r.empresaId, async () => {
    const ml = await ClienteML.criar(deps);
    const erros: string[] = [];
    const tentar = async <T>(nome: string, fn: () => Promise<T>) => { try { return await fn(); } catch (e) { erros.push(`${nome}: ${e instanceof Error ? e.message : String(e)}`); return null; } };
    await tentar("anúncios", () => importarAnunciosML(deps));
    await tentar("Mercado Ads", () => sincronizarAdsML(ml, deps.agora));
    const analise = await tentar("análise", () => analisarAnunciosML(deps));
    await tentar("promoções", () => sincronizarPromocoesML(ml));
    await tentar("reputação", () => sincronizarReputacaoML(ml));
    const alerta = await tentar("alerta", () => alertaDiarioML(analise?.mudancas ?? [], deps));
    return { analise: analise ? { anuncios: analise.anuncios, ganhando: analise.ganhando, perdendo: analise.perdendo, sugestoes: analise.sugestoes, mudancas: analise.mudancas.length } : null, alerta, erros };
  });
}
