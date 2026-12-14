import { gunzipSync } from "node:zlib";
import type { IntegracaoMarketplace } from "@prisma/client";
import { decifrar } from "@/lib/seguranca/segredos";
import type { RespostaHttp, TransporteHttp } from "../mercadolivre";
import {
  BINARIO, MarketplaceError, json, type AdaptadorMarketplace, type DevolucaoNorm, type VisitaNorm, type AnuncioNorm, type AtributoNorm, type CategoriaNorm, type Conexao, type ItemNorm, type PedidoNorm, type PromocaoNorm,
  type RepasseNorm, type Tokens,
} from "../motor/adaptador";
import { enderecoPublico, linkFoto } from "../motor/fotos";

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
 *  - Publicar: se o EAN do produto já existe no catálogo da Amazon, cria só a oferta (LISTING_OFFER_ONLY) no ASIN
 *    encontrado; senão, o anúncio completo pelo tipo de produto (Product Type Definitions): o MXERP preenche o que
 *    vem do cadastro e a tela pede só os campos obrigatórios que faltam. Fotos por link assinado do ERP.
 *  - Devoluções (pedidos enviados por você) e visitas vêm por relatório (Reports API), que a Amazon gera com atraso:
 *    o MXERP pede o relatório numa rodada e lê o pronto na seguinte. Visitas só com o papel Brand Analytics (marca
 *    registrada); devoluções pedem o papel restrito de envio direto ao consumidor. Sem o papel, a Amazon recusa e o
 *    MXERP segue sem (sem erro).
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

// ---------- relatórios (Reports API 2021-06-30): pede numa rodada, lê o pronto na seguinte

type RelatorioAmz = { reportId: string; reportType?: string; processingStatus?: string; createdTime?: string; dataStartTime?: string; dataEndTime?: string; reportDocumentId?: string };
export const SEM_PAPEL = "sem-papel";

/** Relatórios desse tipo criados nos últimos dias (a Amazon guarda por 90 dias). */
async function relatorios(c: Conexao, tipo: string): Promise<RelatorioAmz[] | typeof SEM_PAPEL> {
  const r = await chamar(c, "GET", "/reports/2021-06-30/reports", { reportTypes: tipo, marketplaceIds: MARKETPLACE_BR, pageSize: 50, createdSince: new Date(Date.now() - 4 * 86400_000).toISOString() });
  if (r.status === 403) return SEM_PAPEL;
  const j = json<{ reports?: RelatorioAmz[] }>(r);
  if (r.status !== 200 || !j) throw new MarketplaceError(`Amazon: relatórios ${tipo} (HTTP ${r.status}): ${detalhe(r)}`);
  return j.reports ?? [];
}

async function pedirRelatorio(c: Conexao, tipo: string, inicio: Date, fim: Date, opcoes?: Record<string, string>) {
  const r = await chamar(c, "POST", "/reports/2021-06-30/reports", {}, { reportType: tipo, marketplaceIds: [MARKETPLACE_BR], dataStartTime: inicio.toISOString(), dataEndTime: fim.toISOString(), ...(opcoes ? { reportOptions: opcoes } : {}) });
  return r.status === 202 || r.status === 200;
}

/** Baixa o documento do relatório (descompacta se vier em GZIP). */
async function baixarRelatorio(c: Conexao, docId: string): Promise<string> {
  const d = await ok<{ url?: string; compressionAlgorithm?: string }>(c, "GET", `/reports/2021-06-30/documents/${encodeURIComponent(docId)}`);
  if (!d.url) throw new MarketplaceError("A Amazon não devolveu o endereço do relatório");
  const r = await c.transporte("GET", d.url, { [BINARIO]: "1" }, null);
  if (r.status !== 200) throw new MarketplaceError(`Não deu para baixar o relatório da Amazon (HTTP ${r.status})`);
  const bytes = Buffer.from(r.corpo, "base64");
  return (d.compressionAlgorithm === "GZIP" ? gunzipSync(bytes) : bytes).toString("utf8");
}

/** Planilha (TSV) do relatório → linhas com o nome da coluna. */
export function lerTsv(t: string): Record<string, string>[] {
  const [cab, ...linhas] = t.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  if (!cab) return [];
  const cols = cab.split("\t").map((x) => x.trim().toLowerCase());
  return linhas.map((l) => Object.fromEntries(l.split("\t").map((v, i) => [cols[i], v.trim()])));
}

const DEVOLUCOES = "GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE";
const TRAFEGO = "GET_SALES_AND_TRAFFIC_REPORT";
const FECHADAS = /closed|completed|rejected|cancel/i;

/** Linha do relatório de devoluções → devolução do motor. */
export function devolucaoAmazon(l: Record<string, string>): DevolucaoNorm | null {
  const pedido = l["order id"];
  if (!pedido) return null;
  const quando = data(l["return request date"]) ?? new Date();
  const status = l["return request status"] || "Requested";
  const valor = n((l["refunded amount"] ?? "").replace(",", "."));
  return {
    externoId: l["amazon rma id"] || `${pedido}-${l["merchant sku"] ?? ""}`, pedidoExterno: pedido, tipo: "RETURN", situacao: status, aberta: !FECHADAS.test(status),
    reembolsada: valor > 0, motivo: l["return reason"] || null, detalhe: [l["item name"], l["return quantity"] ? `${l["return quantity"]} un.` : ""].filter(Boolean).join(" · ") || null,
    valor: valor || null, abertaEm: quando, atualizadaEm: quando, dados: l,
  };
}

// ---------- publicar (Product Type Definitions + Listings PUT)

type SubProp = { type?: string; enum?: (string | number | boolean)[]; enumNames?: string[]; title?: string };
type PropAmazon = { title?: string; description?: string; items?: { required?: string[]; properties?: Record<string, SubProp> } };
type SchemaAmazon = { required?: string[]; properties?: Record<string, PropAmazon> };

/** Campos que o MXERP preenche sozinho a partir do cadastro (não aparecem na tela). */
export const AUTO_AMAZON = new Set([
  "item_name", "brand", "manufacturer", "product_description", "externally_assigned_product_identifier", "supplier_declared_has_product_identifier_exemption",
  "merchant_suggested_asin", "condition_type", "item_package_weight", "item_package_dimensions", "main_product_image_locator", "purchasable_offer",
  "fulfillment_availability", "list_price", "skip_offer", "merchant_shipping_group", "country_of_origin",
  ...Array.from({ length: 8 }, (_, i) => `other_product_image_locator_${i + 1}`),
]);
const SISTEMA = new Set(["value", "marketplace_id", "language_tag"]);

async function esquema(c: Conexao, productType: string): Promise<SchemaAmazon> {
  const d = await ok<{ schema?: { link?: { resource?: string } } }>(c, "GET", `/definitions/2020-09-01/productTypes/${encodeURIComponent(productType)}`, {
    marketplaceIds: MARKETPLACE_BR, requirements: "LISTING", requirementsEnforced: "ENFORCED", locale: "pt_BR",
  });
  const url = d.schema?.link?.resource;
  if (!url) throw new MarketplaceError(`A Amazon não devolveu o formulário do tipo de produto ${productType}`);
  const r = await c.transporte("GET", url, { Accept: "application/json" }, null);
  const j = json<SchemaAmazon>(r);
  if (r.status !== 200 || !j) throw new MarketplaceError(`Não deu para baixar o formulário do tipo de produto ${productType} (HTTP ${r.status})`);
  return j;
}

/** Valor digitado → o tipo que o campo pede (número, sim/não ou texto). */
function converter(sp: SubProp | undefined, v: string): string | number | boolean {
  const t = v.trim();
  if (sp?.type === "number" || sp?.type === "integer") { const x = Number(t.replace(",", ".")); return Number.isFinite(x) ? x : t; }
  if (sp?.type === "boolean") return /^(sim|s|true|1|yes)$/i.test(t);
  const i = sp?.enumNames?.findIndex((x) => x.toLowerCase() === t.toLowerCase()) ?? -1;
  return i >= 0 && sp?.enum ? sp.enum[i] : t;
}

/** Um atributo da tela → formato da Amazon: [{ value, marketplace_id, language_tag, …subcampos obrigatórios }]. */
function atributoAmazon(prop: PropAmazon | undefined, v: string) {
  const props = prop?.items?.properties ?? {};
  const item: Record<string, unknown> = { value: converter(props.value, v) };
  if (props.marketplace_id) item.marketplace_id = MARKETPLACE_BR;
  if (props.language_tag) item.language_tag = "pt_BR";
  // subcampos obrigatórios além do valor (ex.: unidade): o primeiro da lista da Amazon
  for (const k of prop?.items?.required ?? []) if (!SISTEMA.has(k) && props[k]?.enum?.length) item[k] = props[k].enum![0];
  return [item];
}

const texto = (v: string) => [{ value: v, language_tag: "pt_BR", marketplace_id: MARKETPLACE_BR }];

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

  async devolucoes(c, de, ate) {
    const l = await relatorios(c, DEVOLUCOES);
    if (l === SEM_PAPEL) return [];
    const feito = l.filter((x) => x.processingStatus === "DONE" && x.reportDocumentId).sort((a, b) => String(b.createdTime).localeCompare(String(a.createdTime)))[0];
    const pendente = l.some((x) => x.processingStatus === "IN_QUEUE" || x.processingStatus === "IN_PROGRESS");
    // um relatório novo por dia (a Amazon limita pedidos repetidos)
    if (!pendente && (!feito || Date.now() - new Date(feito.createdTime ?? 0).getTime() > 20 * 3600_000)) await pedirRelatorio(c, DEVOLUCOES, de, new Date(Math.min(ate.getTime(), Date.now() - 5 * 60_000)));
    if (!feito) return [];
    return lerTsv(await baixarRelatorio(c, feito.reportDocumentId!)).map(devolucaoAmazon).filter((x): x is DevolucaoNorm => !!x);
  },

  async visitas(c) {
    const l = await relatorios(c, TRAFEGO);
    if (l === SEM_PAPEL) return [];
    // um relatório por dia (o de ontem), para ter as visitas de cada SKU por dia
    const ontem = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
    const dia = (x: RelatorioAmz) => (x.dataStartTime ?? "").slice(0, 10);
    if (!l.some((x) => dia(x) === ontem && x.processingStatus !== "CANCELLED" && x.processingStatus !== "FATAL")) {
      await pedirRelatorio(c, TRAFEGO, new Date(`${ontem}T00:00:00Z`), new Date(`${ontem}T23:59:59Z`), { dateGranularity: "DAY", asinGranularity: "SKU" });
    }
    const out: VisitaNorm[] = [];
    const vistos = new Set<string>();
    for (const x of l.filter((r) => r.processingStatus === "DONE" && r.reportDocumentId)) {
      if (vistos.has(dia(x))) continue;
      vistos.add(dia(x));
      const j = JSON.parse(await baixarRelatorio(c, x.reportDocumentId!)) as { salesAndTrafficByAsin?: { sku?: string; trafficByAsin?: { pageViews?: number } }[] };
      for (const a of j.salesAndTrafficByAsin ?? []) if (a.sku) out.push({ anuncioId: a.sku, variacaoId: "", dia: dia(x), visitas: n(a.trafficByAsin?.pageViews) });
    }
    return out;
  },

  async categorias(c, titulo) {
    const termos = titulo.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3).slice(0, 6);
    const d = await ok<{ productTypes?: { name: string; displayName?: string }[] }>(c, "GET", "/definitions/2020-09-01/productTypes", {
      marketplaceIds: MARKETPLACE_BR, itemName: titulo.slice(0, 200), locale: "pt_BR", searchLocale: "pt_BR",
    }).catch(() => ok<{ productTypes?: { name: string; displayName?: string }[] }>(c, "GET", "/definitions/2020-09-01/productTypes", { marketplaceIds: MARKETPLACE_BR, keywords: termos.join(","), locale: "pt_BR" }));
    return (d.productTypes ?? []).slice(0, 15).map((x): CategoriaNorm => ({ id: x.name, nome: x.displayName ? `${x.displayName} (${x.name})` : x.name }));
  },

  async atributos(c, productType) {
    const sch = await esquema(c, productType);
    const obrig = new Set(sch.required ?? []);
    return [...obrig].filter((k) => !AUTO_AMAZON.has(k) && sch.properties?.[k]).map((k): AtributoNorm => {
      const v = sch.properties![k].items?.properties?.value;
      const nomes = v?.enumNames ?? v?.enum?.map(String) ?? [];
      return { id: k, nome: sch.properties![k].title || k, obrigatorio: true, valores: nomes.slice(0, 300).map((x) => ({ id: x, nome: x })) };
    });
  },

  async publicar(c, d, p) {
    const sku = p.codigo;
    const oferta = novaOferta(null, d.preco);
    const estoque = [{ fulfillment_channel_code: "DEFAULT", quantity: Math.max(0, Math.floor(d.quantidade)) }];
    const gtin = p.gtin?.replace(/\D/g, "") || "";
    const enviar = async (productType: string, requirements: "LISTING" | "LISTING_OFFER_ONLY", attributes: Record<string, unknown>) => {
      const r = await ok<{ status?: string; issues?: { message?: string; severity?: string; attributeNames?: string[] }[] }>(c, "PUT", `/listings/2021-08-01/items/${vendedor(c)}/${encodeURIComponent(sku)}`, { marketplaceIds: MARKETPLACE_BR, issueLocale: "pt_BR" }, { productType, requirements, attributes });
      if (r.status !== "ACCEPTED") {
        const erros = (r.issues ?? []).filter((x) => x.severity === "ERROR").map((x) => `${x.message}${x.attributeNames?.length ? ` (${x.attributeNames.join(", ")})` : ""}`);
        throw new MarketplaceError(`A Amazon recusou o anúncio: ${erros.join("; ") || r.status || "sem motivo"}`);
      }
    };
    // 1) o EAN já existe no catálogo: só a oferta no ASIN encontrado
    if (gtin.length >= 8) {
      const cat = await ok<{ items?: { asin: string; productTypes?: { marketplaceId?: string; productType?: string }[] }[] }>(c, "GET", "/catalog/2022-04-01/items", {
        identifiers: gtin, identifiersType: gtin.length === 12 ? "UPC" : "EAN", marketplaceIds: MARKETPLACE_BR, includedData: "productTypes",
      }).catch(() => ({ items: [] }));
      const achado = cat.items?.[0];
      if (achado) {
        const pt = achado.productTypes?.find((x) => !x.marketplaceId || x.marketplaceId === MARKETPLACE_BR)?.productType ?? "PRODUCT";
        await enviar(pt, "LISTING_OFFER_ONLY", {
          merchant_suggested_asin: [{ value: achado.asin, marketplace_id: MARKETPLACE_BR }], condition_type: [{ value: "new_new", marketplace_id: MARKETPLACE_BR }],
          purchasable_offer: [oferta], fulfillment_availability: estoque,
        });
        return { anuncioId: sku, status: "under_review" };
      }
    }
    // 2) produto novo no catálogo, pelo tipo de produto escolhido
    if (!d.categoriaId) throw new MarketplaceError("Escolha o tipo de produto da Amazon");
    const sch = await esquema(c, d.categoriaId);
    const marca = p.marca.trim();
    if (!marca) throw new MarketplaceError(`O produto ${sku} está sem marca: preencha o campo extra "Marca" do produto (a Amazon exige)`);
    const base = await enderecoPublico(null);
    const fotos = p.fotos.slice(0, 9).map((f) => [{ media_location: linkFoto(base, f.id), marketplace_id: MARKETPLACE_BR }]);
    const m = p.medidas;
    const attributes: Record<string, unknown> = {
      item_name: texto(d.titulo.trim().slice(0, 200)), brand: texto(marca), manufacturer: texto(marca), product_description: texto((d.descricao || p.nome).replace(/<[^>]+>/g, " ").trim().slice(0, 2000)),
      condition_type: [{ value: "new_new", marketplace_id: MARKETPLACE_BR }], country_of_origin: [{ value: [1, 2, 3, 6, 7, 8].includes(p.origem) ? "CN" : "BR", marketplace_id: MARKETPLACE_BR }],
      ...(gtin.length >= 8
        ? { externally_assigned_product_identifier: [{ type: gtin.length === 12 ? "upc" : "ean", value: gtin, marketplace_id: MARKETPLACE_BR }] }
        : { supplier_declared_has_product_identifier_exemption: [{ value: true, marketplace_id: MARKETPLACE_BR }] }),
      item_package_weight: [{ value: Math.max(0.01, p.pesoKg), unit: "kilograms", marketplace_id: MARKETPLACE_BR }],
      ...(m ? { item_package_dimensions: [{ length: { value: m.comprimento, unit: "centimeters" }, width: { value: m.largura, unit: "centimeters" }, height: { value: m.altura, unit: "centimeters" }, marketplace_id: MARKETPLACE_BR }] } : {}),
      ...(fotos[0] ? { main_product_image_locator: fotos[0] } : {}),
      ...Object.fromEntries(fotos.slice(1).map((f, i) => [`other_product_image_locator_${i + 1}`, f])),
      purchasable_offer: [oferta], fulfillment_availability: estoque,
    };
    for (const [k, v] of Object.entries(d.atributos)) if (v?.trim() && !AUTO_AMAZON.has(k)) attributes[k] = atributoAmazon(sch.properties?.[k], v);
    // só manda o que o tipo de produto conhece (o resto a Amazon recusa)
    const conhecidos = sch.properties ? Object.fromEntries(Object.entries(attributes).filter(([k]) => k in sch.properties!)) : attributes;
    await enviar(d.categoriaId, "LISTING", conhecidos);
    return { anuncioId: sku, status: "under_review" };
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
