import type { IntegracaoMarketplace } from "@prisma/client";
import { decifrar } from "@/lib/seguranca/segredos";
import type { RespostaHttp, TransporteHttp } from "../mercadolivre";
import {
  MarketplaceError, json, type AdaptadorMarketplace, type AnuncioNorm, type Conexao, type ItemNorm, type PedidoNorm, type PromocaoNorm, type RepasseNorm, type Tokens,
} from "../motor/adaptador";

/**
 * Amazon (Selling Partner API) para o motor dos marketplaces.
 *
 *  - App privado do próprio vendedor ("autorização própria"): na Seller Central, Apps e serviços › Desenvolver apps,
 *    o botão "Autorizar app" gera o refresh token (Atzr|…), que é colado no MXERP. O access token sai do LWA
 *    (api.amazon.com/auth/o2/token) e vale 1 hora. Também aceita o retorno do fluxo OAuth (spapi_oauth_code).
 *  - Brasil fica na região América do Norte (sellingpartnerapi-na) com o marketplace A2Q3Y263D00KWC. Sem assinatura
 *    AWS: só o cabeçalho x-amz-access-token.
 *  - Pedidos: Orders API v2026-01-01 (a v0 sai do ar em março/2027). Repasse: grupos de eventos financeiros (Finances
 *    v0): o grupo transferido para o banco diz quando o dinheiro caiu e os eventos dizem quanto de cada pedido.
 *  - Anúncio = SKU (Listings Items API). Preço, estoque, pausa e promoção mexem no atributo purchasable_offer /
 *    fulfillment_availability por PATCH.
 *  - Não há webhook: a Amazon só avisa por fila da AWS (SQS/EventBridge). Fica a busca de hora em hora.
 */

export const HOST_AMAZON = "https://sellingpartnerapi-na.amazon.com";
export const HOST_LWA = "https://api.amazon.com/auth/o2/token";
export const MARKETPLACE_BR = "A2Q3Y263D00KWC";
const CENTRAL = "https://sellercentral.amazon.com.br";

const n = (v: unknown) => { const x = Number(v ?? 0); return Number.isFinite(x) ? x : 0; };
const arred = (v: number) => Math.round(v * 100) / 100;
const dinheiro = (m: { amount?: unknown; CurrencyAmount?: unknown } | null | undefined) => n(m?.amount ?? m?.CurrencyAmount);
const data = (s: string | null | undefined) => (s ? new Date(s) : null);
const espera = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

// ---------- chamadas

const detalhe = (r: RespostaHttp) => {
  const j = json<{ errors?: { code?: string; message?: string; details?: string }[]; issues?: { message?: string }[] }>(r);
  const e = j?.errors?.[0] ?? j?.issues?.[0];
  return e?.message ? `${e.message}${"code" in e && e.code ? ` (${e.code})` : ""}` : r.corpo.slice(0, 300);
};

type Metodo = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** Chamada à SP-API: renova o token se a Amazon recusar e espera um pouco se passar do limite de chamadas. */
async function chamar(c: Conexao, metodo: Metodo, caminho: string, query: Record<string, string | number | undefined> = {}, corpo?: unknown): Promise<RespostaHttp> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") q.set(k, String(v));
  const url = `${c.extras.host || HOST_AMAZON}${caminho}${q.size ? `?${q}` : ""}`;
  const b = corpo === undefined ? null : JSON.stringify(corpo);
  const ir = async () => c.transporte(metodo, url, { "x-amz-access-token": await c.token(), Accept: "application/json", "User-Agent": "MXERP/1.0 (Language=TypeScript)", ...(b ? { "Content-Type": "application/json" } : {}) }, b);
  let resp = await ir();
  if (resp.status === 403 && /expired|unauthorized|invalid/i.test(resp.corpo)) {
    await c.renovar();
    resp = await ir();
  }
  for (let i = 0; resp.status === 429 && i < 3; i++) {
    await espera(2000 * (i + 1));
    resp = await ir();
  }
  return resp;
}

async function ok<T>(c: Conexao, metodo: Metodo, caminho: string, query: Record<string, string | number | undefined> = {}, corpo?: unknown): Promise<T> {
  const resp = await chamar(c, metodo, caminho, query, corpo);
  const j = json<T>(resp);
  if (resp.status === 429) throw new MarketplaceError(`Amazon: limite de chamadas atingido (${caminho}). Tente de novo em alguns minutos`);
  if (resp.status < 200 || resp.status >= 300 || !j) throw new MarketplaceError(`Amazon: ${caminho} (HTTP ${resp.status}): ${detalhe(resp)}`);
  return j;
}

// ---------- tokens (Login with Amazon)

async function lwa(r: IntegracaoMarketplace, transporte: TransporteHttp, corpo: Record<string, string>): Promise<Tokens> {
  const b = new URLSearchParams({ ...corpo, client_id: r.clientId, client_secret: decifrar(r.clientSecretCifrado) }).toString();
  const resp = await transporte("POST", HOST_LWA, { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", Accept: "application/json" }, b);
  const j = json<{ access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string }>(resp);
  if (resp.status !== 200 || !j?.access_token) {
    const motivo = j?.error_description ?? j?.error ?? resp.corpo.slice(0, 200);
    throw new MarketplaceError(`a Amazon recusou o acesso (HTTP ${resp.status}): ${motivo}. Confira o Client ID/Secret e gere outro token em Autorizar app`);
  }
  return { access: j.access_token, refresh: j.refresh_token ?? corpo.refresh_token ?? null, expiraEm: new Date(Date.now() + (j.expires_in ?? 3600) * 1000) };
}

// ---------- pedidos

type Money = { amount?: string | number; currencyCode?: string };
type Quebra = { type: string; subtotal?: Money };
type ItemAmz = {
  orderItemId: string; quantityOrdered: number; product?: { asin?: string; sellerSku?: string; title?: string };
  proceeds?: { proceedsTotal?: Money; breakdowns?: Quebra[] };
};
export type PedidoAmazon = {
  orderId: string; createdTime: string; lastUpdatedTime: string; salesChannel?: { marketplaceId?: string };
  buyer?: { buyerName?: string; buyerEmail?: string; buyerCompanyName?: string } | null;
  recipient?: { deliveryAddress?: { name?: string } | null } | null;
  proceeds?: { grandTotal?: Money } | null;
  fulfillment?: { fulfillmentStatus?: string; fulfilledBy?: string } | null;
  orderItems: ItemAmz[];
};

const PAGOS = new Set(["UNSHIPPED", "PARTIALLY_SHIPPED", "SHIPPED"]);
const CANCELADOS = new Set(["CANCELLED", "UNFULFILLABLE"]);
const MARCAS: Record<string, string> = { SHIPPED: "enviado", PARTIALLY_SHIPPED: "enviado em parte" };
const INCLUIR = "BUYER,RECIPIENT,PROCEEDS,FULFILLMENT";

const soma = (l: Quebra[] | undefined, tipo: string) => (l ?? []).filter((x) => x.type === tipo).reduce((t, x) => t + dinheiro(x.subtotal), 0);

/** Pedido da Amazon → pedido do motor. Preço do item = (valor do item − desconto) ÷ quantidade. */
export function traduzirPedidoAmazon(o: PedidoAmazon): PedidoNorm {
  const status = o.fulfillment?.fulfillmentStatus ?? "PENDING";
  const itens: ItemNorm[] = [];
  for (const i of o.orderItems ?? []) {
    const qtd = n(i.quantityOrdered);
    if (qtd <= 0) continue;
    const valor = soma(i.proceeds?.breakdowns, "ITEM") - Math.abs(soma(i.proceeds?.breakdowns, "DISCOUNT"));
    const sku = i.product?.sellerSku?.trim() || null;
    itens.push({ anuncioId: sku ?? i.product?.asin ?? i.orderItemId, variacaoId: "", titulo: i.product?.title ?? "Produto", variacao: null, sku, quantidade: qtd, precoUnit: arred(valor / qtd) });
  }
  const fba = o.fulfillment?.fulfilledBy === "AMAZON";
  return {
    externoId: o.orderId, situacaoExterna: status, situacao: CANCELADOS.has(status) ? "CANCELADO" : PAGOS.has(status) ? "PAGO" : "AGUARDANDO_PAGAMENTO",
    criadoEm: data(o.createdTime) ?? new Date(), pagoEm: PAGOS.has(status) ? data(o.createdTime) : null,
    comprador: { id: o.buyer?.buyerEmail ?? null, apelido: null, nome: o.recipient?.deliveryAddress?.name?.trim() || o.buyer?.buyerName?.trim() || o.buyer?.buyerCompanyName?.trim() || null, documento: null },
    itens, totalPago: o.proceeds?.grandTotal ? dinheiro(o.proceeds.grandTotal) : null, recado: fba ? "Pedido FBA (enviado pela Amazon)" : null,
    motivoCancelamento: CANCELADOS.has(status) ? (status === "UNFULFILLABLE" ? "não pode ser atendido" : "cancelado na Amazon") : null,
    marcaHistorico: MARCAS[status] ?? null, dados: o,
  };
}

// ---------- anúncios (Listings Items)

type Oferta = {
  marketplace_id?: string; currency?: string; audience?: string;
  our_price?: { schedule?: { value_with_tax?: number }[] }[];
  discounted_price?: { schedule?: { value_with_tax?: number; start_at?: string; end_at?: string }[] }[];
};
export type ListagemAmazon = {
  sku: string;
  summaries?: { marketplaceId?: string; asin?: string; productType?: string; status?: string[]; itemName?: string; mainImage?: { link?: string } }[];
  attributes?: { purchasable_offer?: Oferta[]; fulfillment_availability?: { fulfillment_channel_code?: string; quantity?: number }[] };
  offers?: { marketplaceId?: string; price?: Money }[];
  fulfillmentAvailability?: { fulfillmentChannelCode?: string; quantity?: number }[];
};

const resumo = (l: ListagemAmazon) => l.summaries?.find((s) => !s.marketplaceId || s.marketplaceId === MARKETPLACE_BR) ?? l.summaries?.[0];
const ofertaBR = (l: ListagemAmazon) => l.attributes?.purchasable_offer?.find((o) => !o.marketplace_id || o.marketplace_id === MARKETPLACE_BR) ?? null;
const precoNormal = (o: Oferta | null) => n(o?.our_price?.[0]?.schedule?.[0]?.value_with_tax);
const ehFba = (l: ListagemAmazon) => (l.fulfillmentAvailability ?? []).some((f) => f.fulfillmentChannelCode && f.fulfillmentChannelCode !== "DEFAULT");

/** Situação: com oferta e à venda = ativo; sem oferta = pausado (a Amazon não tem pausa: o MXERP tira a oferta). */
export function statusAnuncioAmazon(l: ListagemAmazon) {
  const s = resumo(l);
  if (!s) return "under_review";
  const st = s.status ?? [];
  if (!ofertaBR(l) && !(l.offers ?? []).length) return "paused";
  if (st.includes("BUYABLE") || st.includes("DISCOVERABLE")) return "active";
  return "inactive";
}

function anuncioDe(l: ListagemAmazon): AnuncioNorm {
  const s = resumo(l);
  const preco = dinheiro(l.offers?.find((o) => !o.marketplaceId || o.marketplaceId === MARKETPLACE_BR)?.price) || precoNormal(ofertaBR(l));
  const padrao = (l.fulfillmentAvailability ?? []).find((f) => (f.fulfillmentChannelCode ?? "DEFAULT") === "DEFAULT");
  return {
    anuncioId: l.sku, variacaoId: "", titulo: s?.itemName ?? l.sku, sku: l.sku, status: statusAnuncioAmazon(l), preco,
    estoque: ehFba(l) ? null : padrao ? n(padrao.quantity) : null, categoriaId: s?.productType ?? null, imagem: s?.mainImage?.link ?? null,
    permalink: s?.asin ? `https://www.amazon.com.br/dp/${s.asin}` : null,
  };
}

const vendedor = (c: Conexao) => {
  const id = c.r.contaId || c.extras.sellerId;
  if (!id) throw new MarketplaceError("Informe o ID do vendedor (Merchant Token) na configuração da Amazon");
  return encodeURIComponent(id);
};

async function listagens(c: Conexao, incluir: string) {
  const out: ListagemAmazon[] = [];
  let token = "";
  for (let i = 0; i < 200; i++) {
    const d = await ok<{ items?: ListagemAmazon[]; pagination?: { nextToken?: string } }>(c, "GET", `/listings/2021-08-01/items/${vendedor(c)}`, { marketplaceIds: MARKETPLACE_BR, includedData: incluir, pageSize: 20, pageToken: token || undefined });
    out.push(...(d.items ?? []));
    if (!d.pagination?.nextToken) break;
    token = d.pagination.nextToken;
  }
  return out;
}

async function listagem(c: Conexao, sku: string) {
  return ok<ListagemAmazon>(c, "GET", `/listings/2021-08-01/items/${vendedor(c)}/${encodeURIComponent(sku)}`, { marketplaceIds: MARKETPLACE_BR, includedData: "summaries,attributes,offers,fulfillmentAvailability" });
}

type Patch = { op: "replace" | "delete"; path: string; value: unknown[] };

/** PATCH num anúncio (precisa do tipo de produto, que vem do próprio anúncio). */
async function mudar(c: Conexao, l: ListagemAmazon, patches: Patch[]) {
  const productType = resumo(l)?.productType;
  if (!productType) throw new MarketplaceError(`O anúncio ${l.sku} ainda não tem tipo de produto na Amazon (em análise?)`);
  const r = await ok<{ status?: string; issues?: { message?: string; severity?: string }[] }>(c, "PATCH", `/listings/2021-08-01/items/${vendedor(c)}/${encodeURIComponent(l.sku)}`, { marketplaceIds: MARKETPLACE_BR, issueLocale: "pt_BR" }, { productType, patches });
  if (r.status !== "ACCEPTED") {
    const erros = (r.issues ?? []).filter((x) => x.severity !== "WARNING").map((x) => x.message).filter(Boolean);
    throw new MarketplaceError(`A Amazon recusou a mudança: ${erros.join("; ") || r.status || "sem motivo"}`);
  }
}

const novaOferta = (atual: Oferta | null, preco: number, promo?: { preco: number; inicio: Date; fim: Date } | null): Oferta => ({
  ...(atual ?? {}), marketplace_id: MARKETPLACE_BR, currency: "BRL", audience: atual?.audience ?? "ALL",
  our_price: [{ schedule: [{ value_with_tax: arred(preco) }] }],
  ...(promo === null ? { discounted_price: undefined } : promo ? { discounted_price: [{ schedule: [{ value_with_tax: arred(promo.preco), start_at: promo.inicio.toISOString(), end_at: promo.fim.toISOString() }] }] } : {}),
});

const trocarOferta = (o: Oferta): Patch => ({ op: "replace", path: "/attributes/purchasable_offer", value: [JSON.parse(JSON.stringify(o))] });

/** Promoção = preço promocional (discounted_price) da própria oferta; uma por anúncio. */
function promocaoDe(l: ListagemAmazon, agora: Date): PromocaoNorm | null {
  const o = ofertaBR(l);
  const p = o?.discounted_price?.[0]?.schedule?.[0];
  if (!p?.value_with_tax) return null;
  const inicio = data(p.start_at), fim = data(p.end_at);
  if (fim && fim < agora) return null;
  return {
    promocaoId: `PRECO-${l.sku}`, nome: "Preço promocional", tipo: "SALE_PRICE", inicio, fim, noAr: !inicio || inicio <= agora, anuncioId: l.sku,
    precoOriginal: precoNormal(o) || null, precoPromo: n(p.value_with_tax),
  };
}

// ---------- repasses (Finances v0)

type Valor = { CurrencyAmount?: number | string; CurrencyCode?: string };
type ItemEvento = { ItemChargeList?: { ChargeType?: string; ChargeAmount?: Valor }[]; ItemFeeList?: { FeeType?: string; FeeAmount?: Valor }[]; PromotionList?: { PromotionAmount?: Valor }[]; ItemChargeAdjustmentList?: { ChargeType?: string; ChargeAmount?: Valor }[]; ItemFeeAdjustmentList?: { FeeType?: string; FeeAmount?: Valor }[]; PromotionAdjustmentList?: { PromotionAmount?: Valor }[] };
type EventoPedido = { AmazonOrderId?: string; PostedDate?: string; ShipmentItemList?: ItemEvento[]; ShipmentItemAdjustmentList?: ItemEvento[] };
export type GrupoAmazon = { FinancialEventGroupId: string; ProcessingStatus?: string; FundTransferStatus?: string; FundTransferDate?: string; OriginalTotal?: Valor };
type Payload<T> = { payload?: T; errors?: { message?: string }[] };

const ROTULO_TARIFA: Record<string, string> = {
  Commission: "comissão", FixedClosingFee: "tarifa fixa", VariableClosingFee: "tarifa fixa", FBAPerUnitFulfillmentFee: "logística FBA", FBAWeightBasedFee: "logística FBA",
  ShippingChargeback: "frete", ShippingHB: "frete", ShippingCharge: "frete", DigitalServicesFee: "serviços digitais",
};

/** Soma o que a Amazon creditou/descontou de cada pedido nos eventos de um grupo de repasse. */
function somarEventos(eventos: EventoPedido[], porPedido: Map<string, RepasseNorm>, quando: Date, sinal = 1) {
  for (const e of eventos) {
    if (!e.AmazonOrderId) continue;
    const r = porPedido.get(e.AmazonOrderId) ?? { externoId: e.AmazonOrderId, liquido: 0, liberadoEm: quando, detalhe: [] };
    const tarifa = (rotulo: string, v: number) => {
      if (!v) return;
      const x = r.detalhe.find((d) => d.rotulo === rotulo);
      if (x) x.valor = arred(x.valor + v); else r.detalhe.push({ rotulo, valor: arred(v) });
    };
    for (const i of [...(e.ShipmentItemList ?? []), ...(e.ShipmentItemAdjustmentList ?? [])]) {
      for (const ch of [...(i.ItemChargeList ?? []), ...(i.ItemChargeAdjustmentList ?? [])]) {
        const v = n(ch.ChargeAmount?.CurrencyAmount);
        r.liquido += v;
        if (sinal < 0) tarifa("devolução", v);
      }
      for (const f of [...(i.ItemFeeList ?? []), ...(i.ItemFeeAdjustmentList ?? [])]) {
        const v = n(f.FeeAmount?.CurrencyAmount);
        r.liquido += v;
        tarifa(ROTULO_TARIFA[f.FeeType ?? ""] ?? "outras tarifas", v);
      }
      for (const p of [...(i.PromotionList ?? []), ...(i.PromotionAdjustmentList ?? [])]) {
        const v = n(p.PromotionAmount?.CurrencyAmount);
        r.liquido += v;
        tarifa("promoção", v);
      }
    }
    r.liquido = arred(r.liquido);
    porPedido.set(e.AmazonOrderId, r);
  }
}

// ---------- o adaptador

export const adaptadorAmazon: AdaptadorMarketplace = {
  canal: "AMAZON",

  /** App privado: a pessoa gera o token em "Autorizar app" na página de apps da Seller Central. */
  linkAutorizacao() {
    return `${CENTRAL}/sellingpartner/developerconsole`;
  },

  lerRetorno(colado) {
    const s = colado.trim();
    if (!s) throw new MarketplaceError("Cole o token de atualização (Atzr|…) gerado em Autorizar app, na Seller Central");
    if (/^Atzr\|/.test(s)) return { code: s, state: null };
    let u: URL;
    try { u = new URL(/^https?:\/\//i.test(s) ? s : `https://x/?${s.replace(/^\?/, "")}`); } catch { throw new MarketplaceError("Cole o token de atualização (começa com Atzr|)"); }
    const code = u.searchParams.get("spapi_oauth_code");
    if (!code) throw new MarketplaceError("Isto não é um token da Amazon. Na Seller Central, em Desenvolver apps, clique em Autorizar app e copie o token de atualização (começa com Atzr|)");
    return { code, state: u.searchParams.get("state"), contaId: u.searchParams.get("selling_partner_id") };
  },

  trocarCodigo(r, code, transporte) {
    // token colado (autorização própria) ou código do fluxo OAuth
    return /^Atzr\|/.test(code) ? lwa(r, transporte, { grant_type: "refresh_token", refresh_token: code }) : lwa(r, transporte, { grant_type: "authorization_code", code });
  },
  renovarToken: (r, refresh, transporte) => lwa(r, transporte, { grant_type: "refresh_token", refresh_token: refresh }),

  async loja(c, contaId) {
    const d = await ok<Payload<{ marketplace?: { id?: string; countryCode?: string }; participation?: { isParticipating?: boolean }; storeName?: string }[]>>(c, "GET", "/sellers/v1/marketplaceParticipations");
    const br = (d.payload ?? []).find((x) => x.marketplace?.id === MARKETPLACE_BR);
    if (!br) throw new MarketplaceError("Esta conta não vende na Amazon Brasil (amazon.com.br). Autorize com a conta da loja do Brasil");
    const sellerId = contaId || c.extras.sellerId;
    if (!sellerId) throw new MarketplaceError("Informe o ID do vendedor (Merchant Token) na configuração antes de conectar");
    return { contaId: sellerId, contaNome: br.storeName || "Loja Amazon" };
  },

  async pedidosAlterados(c, de, ate) {
    // a Amazon recusa um fim muito perto de agora
    const fim = new Date(Math.min(ate.getTime(), Date.now() - 3 * 60_000));
    if (fim <= de) return [];
    const out: PedidoNorm[] = [];
    let token = "";
    for (let i = 0; i < 50; i++) {
      const d = await ok<{ orders?: PedidoAmazon[]; pagination?: { nextToken?: string } }>(c, "GET", "/orders/2026-01-01/orders", {
        marketplaceIds: MARKETPLACE_BR, lastUpdatedAfter: de.toISOString(), lastUpdatedBefore: fim.toISOString(), includedData: INCLUIR, maxResultsPerPage: 100, paginationToken: token || undefined,
      });
      out.push(...(d.orders ?? []).map(traduzirPedidoAmazon));
      if (!d.pagination?.nextToken) break;
      token = d.pagination.nextToken;
    }
    return out;
  },

  async pedidos(c, ids) {
    const out: PedidoNorm[] = [];
    for (const id of ids) {
      const resp = await chamar(c, "GET", `/orders/2026-01-01/orders/${encodeURIComponent(id)}`, { includedData: INCLUIR });
      if (resp.status === 404) continue;
      const j = json<{ order?: PedidoAmazon }>(resp);
      if (resp.status !== 200 || !j?.order) throw new MarketplaceError(`Amazon: pedido ${id} (HTTP ${resp.status}): ${detalhe(resp)}`);
      out.push(traduzirPedidoAmazon(j.order));
    }
    return out;
  },

  async repasses(c, de, ate) {
    // grupos que começaram até 60 dias antes (um grupo dura ~14 dias) e foram transferidos no período
    const grupos: GrupoAmazon[] = [];
    let token = "";
    const inicio = new Date(Math.max(de.getTime() - 60 * 86400_000, Date.now() - 179 * 86400_000));
    for (let i = 0; i < 20; i++) {
      const d = await ok<Payload<{ FinancialEventGroupList?: GrupoAmazon[]; NextToken?: string }>>(c, "GET", "/finances/v0/financialEventGroups", { FinancialEventGroupStartedAfter: inicio.toISOString(), MaxResultsPerPage: 100, NextToken: token || undefined });
      grupos.push(...(d.payload?.FinancialEventGroupList ?? []));
      if (!d.payload?.NextToken) break;
      token = d.payload.NextToken;
    }
    const pagos = grupos.filter((g) => g.ProcessingStatus === "Closed" && g.FundTransferDate && new Date(g.FundTransferDate) >= de && new Date(g.FundTransferDate) <= ate);
    const porPedido = new Map<string, RepasseNorm>();
    for (const g of pagos) {
      const quando = new Date(g.FundTransferDate!);
      let t = "";
      for (let i = 0; i < 50; i++) {
        const d = await ok<Payload<{ FinancialEvents?: { ShipmentEventList?: EventoPedido[]; RefundEventList?: EventoPedido[] }; NextToken?: string }>>(c, "GET", `/finances/v0/financialEventGroups/${encodeURIComponent(g.FinancialEventGroupId)}/financialEvents`, { MaxResultsPerPage: 100, NextToken: t || undefined });
        somarEventos(d.payload?.FinancialEvents?.ShipmentEventList ?? [], porPedido, quando);
        somarEventos(d.payload?.FinancialEvents?.RefundEventList ?? [], porPedido, quando, -1);
        if (!d.payload?.NextToken) break;
        t = d.payload.NextToken;
      }
    }
    return [...porPedido.values()];
  },

  async anuncios(c) {
    return (await listagens(c, "summaries,attributes,offers,fulfillmentAvailability")).map(anuncioDe);
  },

  async alterarPreco(c, a, preco) {
    const l = await listagem(c, a.anuncioId);
    await mudar(c, l, [trocarOferta(novaOferta(ofertaBR(l), preco))]);
  },

  async pausar(c, anuncioId, pausar, preco) {
    const l = await listagem(c, anuncioId);
    if (pausar) {
      await mudar(c, l, [{ op: "delete", path: "/attributes/purchasable_offer", value: [{ marketplace_id: MARKETPLACE_BR, currency: "BRL" }] }]);
      return;
    }
    const p = precoNormal(ofertaBR(l)) || preco || 0;
    if (!(p > 0)) throw new MarketplaceError("Para reativar, informe o preço do anúncio (a Amazon tira o preço ao pausar)");
    await mudar(c, l, [trocarOferta(novaOferta(null, p))]);
  },

  async enviarEstoque(c, a, qtd) {
    const l = await listagem(c, a.anuncioId);
    if (ehFba(l)) return; // estoque FBA é da Amazon
    await mudar(c, l, [{ op: "replace", path: "/attributes/fulfillment_availability", value: [{ fulfillment_channel_code: "DEFAULT", quantity: Math.max(0, Math.floor(qtd)) }] }]);
  },

  async promocoes(c) {
    const agora = new Date();
    return (await listagens(c, "summaries,attributes")).map((l) => promocaoDe(l, agora)).filter((x): x is PromocaoNorm => !!x);
  },

  async criarPromocao(c, d) {
    const l = await listagem(c, d.anuncioId);
    const o = ofertaBR(l);
    const normal = precoNormal(o) || dinheiro(l.offers?.[0]?.price);
    if (!(normal > 0)) throw new MarketplaceError("O anúncio está sem preço na Amazon (pausado?): reative antes de criar a promoção");
    if (d.preco >= normal) throw new MarketplaceError(`O preço da promoção tem que ser menor que o preço normal (${normal.toFixed(2).replace(".", ",")})`);
    await mudar(c, l, [trocarOferta(novaOferta(o, normal, { preco: d.preco, inicio: d.inicio, fim: d.fim }))]);
    return { promocaoId: `PRECO-${l.sku}` };
  },

  async sairPromocao(c, _promocaoId, anuncioId) {
    const l = await listagem(c, anuncioId);
    const o = ofertaBR(l);
    if (!o?.discounted_price) return;
    await mudar(c, l, [trocarOferta(novaOferta(o, precoNormal(o), null))]);
  },

  notificacao() {
    return null; // a Amazon não manda webhook (só fila da AWS)
  },
};
