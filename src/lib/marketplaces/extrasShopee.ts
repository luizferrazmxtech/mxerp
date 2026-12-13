import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { naLoja } from "@/lib/empresa/loja";
import type { TransporteWhatsapp } from "@/lib/whatsapp/mxchat";
import { custoDoProduto, impostoPct } from "./custosML";
import type { Mudanca } from "./extrasML";
import { avisarShopee } from "./atendimentoShopee";
import { ClienteShopee, ShopeeError, faixasDaIntegracao, integracaoShopee, type DepsShopee } from "./shopee";
import { NAO_ENCERRADO } from "./tipos";
import { CANAL_SHOPEE, custosShopee } from "./tiposShopee";

/**
 * Extras da Shopee:
 *  - promoções (descontos da loja): as que estão no ar ou agendadas, com a margem no preço promocional; criar e tirar
 *    produto de promoção só pela tela, com confirmação;
 *  - saúde da loja (account health: atrasos, cancelamentos, avaliação);
 *  - alerta diário no WhatsApp e a rotina de uma vez por dia (anúncios, análise, promoções, saúde, alerta).
 */

const D = (v: number) => new Prisma.Decimal(v.toFixed(2));
const diaIso = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const deSeg = (s: number | null | undefined) => (s ? new Date(Number(s) * 1000) : null);

async function paramsCustos() {
  const r = await integracaoShopee();
  const imp = await impostoPct(r);
  return { r, fixos: { impostoPct: imp.pct, embalagem: Number(r?.embalagemCusto ?? 0), outrosPct: Number(r?.outrosCustosPct ?? 0), faixas: faixasDaIntegracao(r), extra: Number(r?.tarifaExtraItem ?? 0) } };
}

/** Margem e lucro de um anúncio num preço (custo do produto ligado). */
export async function margemNoPrecoShopee(anuncioRefId: string, preco: number) {
  const a = await prisma.anuncioMarketplace.findUniqueOrThrow({ where: { id: anuncioRefId } });
  if (!a.produtoId) throw new ShopeeError("Ligue o anúncio a um produto para calcular a margem");
  const { r, fixos } = await paramsCustos();
  const c = custosShopee(preco, { ...fixos, custo: await custoDoProduto(a.produtoId) });
  return { margemPct: c.margemPct, lucro: c.lucro, margemMinima: Number(r?.margemMinimaPct ?? 10) };
}

// ---------- promoções (descontos da loja)

type Desconto = { discount_id: number; discount_name?: string; start_time?: number; end_time?: number; status?: string };
type ItemDesconto = { item_id: number; item_name?: string; item_original_price?: number; item_promotion_price?: number; model_list?: { model_id: number; model_original_price?: number; model_promotion_price?: number }[] };

/** Descontos no ar e agendados, um registro por anúncio, com a margem no preço promocional. */
export async function sincronizarPromocoesShopee(sh: ClienteShopee) {
  const { fixos } = await paramsCustos();
  await prisma.promocaoMarketplace.updateMany({ where: { canal: CANAL_SHOPEE }, data: { visto: false } });
  let n = 0;
  for (const status of ["ongoing", "upcoming"]) {
    for (let pag = 1; pag <= 10; pag++) {
      const l = await sh.get<{ discount_list?: Desconto[]; more?: boolean }>("/api/v2/discount/get_discount_list", { discount_status: status, page_no: pag, page_size: 100 });
      for (const d of l.discount_list ?? []) {
        const det = await sh.get<{ item_list?: ItemDesconto[] }>("/api/v2/discount/get_discount", { discount_id: d.discount_id, page_no: 1, page_size: 100 });
        for (const it of det.item_list ?? []) {
          const promo = it.model_list?.length ? Math.min(...it.model_list.map((m) => Number(m.model_promotion_price ?? 0)).filter((x) => x > 0)) : Number(it.item_promotion_price ?? 0);
          const orig = it.model_list?.length ? Math.min(...it.model_list.map((m) => Number(m.model_original_price ?? 0)).filter((x) => x > 0)) : Number(it.item_original_price ?? 0);
          const a = await prisma.anuncioMarketplace.findFirst({ where: { canal: CANAL_SHOPEE, anuncioId: String(it.item_id), ...NAO_ENCERRADO }, orderBy: { variacaoId: "asc" } });
          const c = a?.produtoId && promo > 0 ? custosShopee(promo, { ...fixos, custo: await custoDoProduto(a.produtoId) }) : null;
          const dados = {
            tipo: "DESCONTO", nome: d.discount_name ?? null, inicio: deSeg(d.start_time), fim: deSeg(d.end_time), status: status === "ongoing" ? "started" : "pending",
            precoOriginal: Number.isFinite(orig) && orig > 0 ? D(orig) : null, precoPromo: Number.isFinite(promo) && promo > 0 ? D(promo) : null,
            margemPct: c ? D(c.margemPct) : null, lucro: c ? D(c.lucro) : null, visto: true, erro: null,
          };
          await prisma.promocaoMarketplace.upsert({
            where: { canal_promocaoId_anuncioId: { canal: CANAL_SHOPEE, promocaoId: String(d.discount_id), anuncioId: String(it.item_id) } },
            create: { canal: CANAL_SHOPEE, promocaoId: String(d.discount_id), anuncioId: String(it.item_id), ...dados }, update: dados,
          });
          n++;
        }
      }
      if (!l.more) break;
    }
  }
  await prisma.promocaoMarketplace.deleteMany({ where: { canal: CANAL_SHOPEE, visto: false } });
  return n;
}

/**
 * Cria um desconto da loja para um anúncio (todas as variações com o mesmo preço). Só é chamada depois da confirmação
 * na tela, que mostra a margem no preço promocional.
 */
export async function criarPromocaoShopee(d: { anuncioRefId: string; preco: number; inicio: Date; fim: Date; nome?: string; limite?: number }, deps: DepsShopee = {}) {
  const a = await prisma.anuncioMarketplace.findUniqueOrThrow({ where: { id: d.anuncioRefId } });
  if (a.canal !== CANAL_SHOPEE) throw new ShopeeError("Este anúncio não é da Shopee");
  if (!(d.preco > 0)) throw new ShopeeError("Informe o preço promocional");
  if (a.preco != null && d.preco >= Number(a.preco)) throw new ShopeeError(`O preço promocional tem que ser menor que o preço atual (${reais(Number(a.preco))})`);
  const agora = deps.agora ?? new Date();
  const inicio = d.inicio.getTime() < agora.getTime() + 60 * 60_000 ? new Date(agora.getTime() + 65 * 60_000) : d.inicio; // a Shopee pede início pelo menos 1 h à frente
  if (d.fim.getTime() <= inicio.getTime() + 60 * 60_000) throw new ShopeeError("O fim da promoção tem que ser pelo menos 1 hora depois do início");
  if (d.fim.getTime() - inicio.getTime() > 180 * 86400_000) throw new ShopeeError("A promoção da Shopee dura no máximo 180 dias");
  const sh = await ClienteShopee.criar(deps);
  const variacoes = await prisma.anuncioMarketplace.findMany({ where: { canal: CANAL_SHOPEE, anuncioId: a.anuncioId, ...NAO_ENCERRADO }, select: { variacaoId: true } });
  const novo = await sh.post<{ discount_id?: number }>("/api/v2/discount/add_discount", {
    discount_name: (d.nome?.trim() || `MXERP ${a.titulo}`).slice(0, 60), start_time: Math.floor(inicio.getTime() / 1000), end_time: Math.floor(d.fim.getTime() / 1000),
  });
  if (!novo.discount_id) throw new ShopeeError("A Shopee não devolveu o número da promoção criada");
  const comModelo = variacoes.some((v) => v.variacaoId);
  const item = {
    item_id: Number(a.anuncioId), purchase_limit: Math.max(0, Math.floor(d.limite ?? 0)),
    ...(comModelo ? { model_list: variacoes.filter((v) => v.variacaoId).map((v) => ({ model_id: Number(v.variacaoId), model_promotion_price: Math.round(d.preco * 100) / 100 })) } : { item_promotion_price: Math.round(d.preco * 100) / 100 }),
  };
  const r = await sh.post<{ error_list?: { item_id: number; fail_message?: string; fail_error?: string }[] }>("/api/v2/discount/add_discount_item", { discount_id: novo.discount_id, item_list: [item] });
  const falha = r.error_list?.find((x) => x.fail_message || x.fail_error);
  if (falha) {
    await sh.post("/api/v2/discount/delete_discount", { discount_id: novo.discount_id }).catch(() => null);
    throw new ShopeeError(`A Shopee não aceitou o produto na promoção: ${falha.fail_message ?? falha.fail_error}`);
  }
  await sincronizarPromocoesShopee(sh).catch(() => 0);
  return { discountId: novo.discount_id, inicio };
}

/** Tira o anúncio de uma promoção (com confirmação na tela). */
export async function sairPromocaoShopee(promocaoRefId: string, deps: DepsShopee = {}) {
  const p = await prisma.promocaoMarketplace.findUniqueOrThrow({ where: { id: promocaoRefId } });
  if (p.canal !== CANAL_SHOPEE) throw new ShopeeError("Esta promoção não é da Shopee");
  const sh = await ClienteShopee.criar(deps);
  const variacoes = await prisma.anuncioMarketplace.findMany({ where: { canal: CANAL_SHOPEE, anuncioId: p.anuncioId }, select: { variacaoId: true } });
  const modelos = variacoes.filter((v) => v.variacaoId).map((v) => Number(v.variacaoId));
  for (const model_id of modelos.length ? modelos : [0]) {
    await sh.post("/api/v2/discount/delete_discount_item", { discount_id: Number(p.promocaoId), item_id: Number(p.anuncioId), model_id });
  }
  await prisma.promocaoMarketplace.delete({ where: { id: p.id } });
}

// ---------- saúde da loja

export type MetricaSaude = { nome: string; atual: string; meta: string; ok: boolean | null };

/** Indicadores da saúde da loja (atraso no envio, cancelamento, avaliação…), guardados em reputacao. */
export async function sincronizarSaudeShopee(sh: ClienteShopee) {
  const r = await sh.get<Record<string, unknown>>("/api/v2/account_health/shop_performance");
  await prisma.integracaoMarketplace.update({ where: { id: CANAL_SHOPEE }, data: { reputacao: r as Prisma.InputJsonValue, reputacaoEm: new Date() } });
  return r;
}

/** Lê os indicadores guardados num formato simples para a tela (a resposta da Shopee varia por região). */
export function metricasSaude(j: unknown): { geral: string | null; metricas: MetricaSaude[] } {
  const o = (j ?? {}) as { overall_performance?: { rating?: number | string; fulfillment_failed?: number; listing_failed?: number; custom_service_failed?: number }; metric_list?: { metric_name?: string; current_period?: number | null; target?: { value?: number; comparator?: string } | null; unit?: number }[] };
  const nota = o.overall_performance?.rating;
  const geral = nota == null ? null : ({ 1: "Ruim", 2: "Melhorar", 3: "Boa", 4: "Excelente" } as Record<string, string>)[String(nota)] ?? String(nota);
  const metricas = (o.metric_list ?? []).filter((m) => m.metric_name).slice(0, 20).map((m) => {
    const v = m.current_period, alvo = m.target?.value, comp = m.target?.comparator ?? "<=";
    const ok = v == null || alvo == null ? null : comp.includes("<") ? v <= alvo : v >= alvo;
    const fmt = (x: number | null | undefined) => (x == null ? "—" : m.unit === 2 ? `${x}%` : String(x));
    return { nome: String(m.metric_name).replace(/_/g, " "), atual: fmt(v), meta: alvo == null ? "—" : `${comp} ${fmt(alvo)}`, ok };
  });
  return { geral, metricas };
}

// ---------- alerta diário e rotina

/** Resumo do dia no WhatsApp: anúncios que viraram prejuízo ou zeraram o estoque, e o que está esperando alguém. */
export async function alertaDiarioShopee(mudancas: Mudanca[], deps: { whatsapp?: TransporteWhatsapp; agora?: Date; forcar?: boolean } = {}) {
  const r = await integracaoShopee();
  if (!r?.avisoDiario || !r.avisoNumeros.length) return { enviado: 0, motivo: "aviso diário desligado ou sem número" };
  const hoje = diaIso(deps.agora ?? new Date());
  if (r.ultimoAlertaDia === hoje && !deps.forcar) return { enviado: 0, motivo: "já enviado hoje" };
  const [avaliacoes, devolucoes, sugestoes, semVinculo] = await Promise.all([
    prisma.perguntaMarketplace.count({ where: { canal: CANAL_SHOPEE, status: "UNANSWERED", nota: { lte: 3 } } }),
    prisma.reclamacaoMarketplace.count({ where: { canal: CANAL_SHOPEE, acao: "PENDENTE", OR: [{ status: "opened" }, { beneficiado: { contains: "complainant" } }] } }),
    prisma.anuncioMarketplace.count({ where: { canal: CANAL_SHOPEE, precoSugerido: { not: null }, status: "active" } }),
    naLoja(r.empresaId, () => prisma.pedidoMarketplace.count({ where: { canal: CANAL_SHOPEE, etapa: "SEM_VINCULO" } })),
  ]);
  const grupo = (tipo: Mudanca["tipo"], titulo: string) => {
    const l = mudancas.filter((m) => m.tipo === tipo);
    return l.length ? ["", `*${titulo} (${l.length}):*`, ...l.slice(0, 8).map((m) => `• ${m.titulo.slice(0, 45)}: ${m.detalhe}`), ...(l.length > 8 ? [`… e mais ${l.length - 8}`] : [])] : [];
  };
  const pend = [
    avaliacoes && `${avaliacoes} avaliação(ões) de 1 a 3 estrelas sem resposta`, devolucoes && `${devolucoes} devolução(ões) para ver`,
    sugestoes && `${sugestoes} sugestão(ões) de preço para confirmar`, semVinculo && `${semVinculo} pedido(s) esperando ligar o produto`,
  ].filter(Boolean);
  if (!mudancas.length && !pend.length) {
    await prisma.integracaoMarketplace.update({ where: { id: CANAL_SHOPEE }, data: { ultimoAlertaDia: hoje } });
    return { enviado: 0, motivo: "nada a avisar" };
  }
  const texto = [
    "*Shopee: resumo do dia*", ...grupo("PREJUIZO", "Viraram prejuízo"), ...grupo("ESTOQUE", "Estoque zerado"),
    ...(pend.length ? ["", `Esperando você: ${pend.join(", ")}.`] : []), "", "Veja em Vendas › Marketplaces › Shopee.",
  ].join("\n");
  const n = await avisarShopee(texto, deps);
  if (n) await prisma.integracaoMarketplace.update({ where: { id: CANAL_SHOPEE }, data: { ultimoAlertaDia: hoje } });
  return { enviado: n };
}

/** Promoções e saúde da loja (botão "Atualizar" da tela de promoções). */
export async function sincronizarExtrasShopee(deps: DepsShopee = {}) {
  const r = await integracaoShopee();
  if (!r?.refreshTokenCifrado) throw new ShopeeError("A Shopee não está conectada");
  return naLoja(r.empresaId, async () => {
    const sh = await ClienteShopee.criar(deps);
    const erros: string[] = [];
    const tentar = async <T>(nome: string, fn: () => Promise<T>) => { try { return await fn(); } catch (e) { erros.push(`${nome}: ${e instanceof Error ? e.message : String(e)}`); return null; } };
    const promocoes = await tentar("promoções", () => sincronizarPromocoesShopee(sh));
    await tentar("saúde da loja", () => sincronizarSaudeShopee(sh));
    return { promocoes, erros };
  });
}

/** Uma vez por dia (agendador): traz os anúncios, analisa, atualiza promoções e saúde e manda o alerta do dia. */
export async function rotinaDiariaShopee(deps: DepsShopee & { whatsapp?: TransporteWhatsapp } = {}) {
  const r = await integracaoShopee();
  if (!r?.refreshTokenCifrado || !r.ativo) return { ignorado: "Shopee não conectada" };
  const { importarAnunciosShopee, analisarAnunciosShopee } = await import("./anunciosShopee");
  return naLoja(r.empresaId, async () => {
    const sh = await ClienteShopee.criar(deps);
    const erros: string[] = [];
    const tentar = async <T>(nome: string, fn: () => Promise<T>) => { try { return await fn(); } catch (e) { erros.push(`${nome}: ${e instanceof Error ? e.message : String(e)}`); return null; } };
    await tentar("anúncios", () => importarAnunciosShopee(deps));
    const analise = await tentar("análise", () => analisarAnunciosShopee(deps));
    await tentar("promoções", () => sincronizarPromocoesShopee(sh));
    await tentar("saúde da loja", () => sincronizarSaudeShopee(sh));
    const alerta = await tentar("alerta", () => alertaDiarioShopee(analise?.mudancas ?? [], deps));
    return { analise: analise ? { anuncios: analise.anuncios, ganhando: analise.ganhando, perdendo: analise.perdendo, sugestoes: analise.sugestoes } : null, alerta, erros };
  });
}
