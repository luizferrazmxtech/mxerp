import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IntegracaoMarketplace } from "@prisma/client";
import { decifrar } from "@/lib/seguranca/segredos";
import type { RespostaHttp, TransporteHttp } from "../mercadolivre";
import {
  MarketplaceError, json, type AdaptadorMarketplace, type AnuncioNorm, type AtributoNorm, type Conexao, type ConversaNorm, type DevolucaoNorm, type ItemNorm,
  type PedidoNorm, type PromocaoNorm, type RepasseNorm, type Tokens,
} from "../motor/adaptador";

/**
 * TikTok Shop (Partner API, versão 202309) para o motor dos marketplaces.
 *
 *  - App do próprio Luiz no Partner Center (App Key + App Secret + Service ID). Cada chamada leva app_key, timestamp,
 *    shop_cipher e a assinatura HMAC-SHA256 (segredo + caminho + parâmetros em ordem + corpo + segredo). O token vai
 *    no cabeçalho x-tts-access-token; dura dias e é renovado pelo refresh token.
 *  - Pedido: line_items vem uma linha por unidade; aqui elas são juntadas por SKU (quantidade = nº de linhas).
 *    Valor do item = preço original − desconto do vendedor (o desconto da plataforma é bancado pelo TikTok).
 *  - Repasse: extrato (statements) e as transações de cada extrato; settlement_amount = o que cai para o vendedor.
 *  - Aviso (webhook): o TikTok assina com HMAC-SHA256(app_key + corpo, app_secret) no cabeçalho Authorization.
 */

export const HOST_TIKTOK = "https://open-api.tiktokglobalshop.com";
export const HOST_AUTH_TIKTOK = "https://auth.tiktok-shops.com";
const V = "202309";

const seg = (d: Date) => Math.floor(d.getTime() / 1000);
const deSeg = (s: number | string | null | undefined) => (s ? new Date(Number(s) * 1000) : null);
const n = (v: unknown) => { const x = Number(v ?? 0); return Number.isFinite(x) ? x : 0; };
const dinheiro = (v: unknown) => (v && typeof v === "object" ? n((v as { amount?: unknown }).amount) : n(v));

/** Assinatura: HMAC-SHA256(segredo, segredo + caminho + chave1valor1… (sem sign e access_token, em ordem) + corpo + segredo). */
export function assinarTikTok(segredo: string, caminho: string, params: Record<string, string>, corpo = "") {
  const base = Object.keys(params).filter((k) => k !== "sign" && k !== "access_token").sort().map((k) => `${k}${params[k]}`).join("");
  return createHmac("sha256", segredo).update(`${segredo}${caminho}${base}${corpo}${segredo}`).digest("hex");
}

/** Assinatura do aviso (webhook): HMAC-SHA256(app_secret, app_key + corpo). */
export const assinarAvisoTikTok = (appKey: string, segredo: string, corpo: string) => createHmac("sha256", segredo).update(`${appKey}${corpo}`).digest("hex");

type Resp<T> = { code?: number; message?: string; data?: T; request_id?: string };

const detalhe = (r: RespostaHttp) => {
  const j = json<Resp<unknown>>(r);
  return j?.message ? `${j.message}${j.code ? ` (código ${j.code})` : ""}` : r.corpo.slice(0, 300);
};

/** Códigos de token vencido/inválido: renova e tenta de novo uma vez. */
const ERRO_TOKEN = new Set([105001, 105002, 105005, 36004004]);

/** Chamada assinada. `semLoja` = caminhos que não aceitam shop_cipher (autorização, upload de imagem). */
async function chamar(c: Conexao, metodo: "GET" | "POST" | "PUT" | "DELETE", caminho: string, query: Record<string, string | number> = {}, corpo?: unknown, semLoja = false): Promise<RespostaHttp> {
  const segredo = decifrar(c.r.clientSecretCifrado);
  const multipart = typeof FormData !== "undefined" && corpo instanceof FormData;
  const b = corpo === undefined ? null : multipart ? (corpo as FormData) : JSON.stringify(corpo);
  const montar = async () => {
    const params: Record<string, string> = { app_key: c.r.clientId, timestamp: String(seg(new Date())) };
    for (const [k, v] of Object.entries(query)) params[k] = String(v);
    if (!semLoja && c.extras.cipher) params.shop_cipher = c.extras.cipher;
    params.sign = assinarTikTok(segredo, caminho, params, typeof b === "string" ? b : "");
    const headers: Record<string, string> = { "x-tts-access-token": await c.token(), Accept: "application/json", ...(multipart ? {} : { "Content-Type": "application/json" }) };
    return { url: `${c.extras.host || HOST_TIKTOK}${caminho}?${new URLSearchParams(params)}`, headers };
  };
  let m = await montar();
  let resp = await c.transporte(metodo, m.url, m.headers, b);
  const j = json<Resp<unknown>>(resp);
  if (resp.status === 401 || (j?.code != null && ERRO_TOKEN.has(j.code))) {
    await c.renovar();
    m = await montar();
    resp = await c.transporte(metodo, m.url, m.headers, b);
  }
  return resp;
}

/** Chamada que devolve o "data" e transforma o erro do TikTok em MarketplaceError. */
async function ok<T>(c: Conexao, metodo: "GET" | "POST" | "PUT" | "DELETE", caminho: string, query: Record<string, string | number> = {}, corpo?: unknown, semLoja = false): Promise<T> {
  const resp = await chamar(c, metodo, caminho, query, corpo, semLoja);
  const j = json<Resp<T>>(resp);
  if (!j) throw new MarketplaceError(`Resposta inválida do TikTok Shop (${caminho}, HTTP ${resp.status})`);
  if (resp.status !== 200 || (j.code ?? 0) !== 0) throw new MarketplaceError(`TikTok Shop: ${caminho.replace(`/${V}`, "")} (HTTP ${resp.status}): ${detalhe(resp)}`);
  return (j.data ?? ({} as T));
}

// ---------- tokens

type TokenApi = { access_token?: string; access_token_expire_in?: number; refresh_token?: string; refresh_token_expire_in?: number; seller_name?: string; open_id?: string };

/** O TikTok devolve o vencimento como data (segundos desde 1970); se vier em segundos de duração, soma a agora. */
const vence = (v: number | undefined, padraoSeg: number) => {
  const x = Number(v ?? 0);
  if (x > 1_000_000_000) return new Date(x * 1000);
  return new Date(Date.now() + (x > 0 ? x : padraoSeg) * 1000);
};

async function token(r: IntegracaoMarketplace, transporte: TransporteHttp, q: Record<string, string>): Promise<Tokens> {
  const caminho = q.grant_type === "refresh_token" ? "/api/v2/token/refresh" : "/api/v2/token/get";
  const url = `${HOST_AUTH_TIKTOK}${caminho}?${new URLSearchParams({ app_key: r.clientId, app_secret: decifrar(r.clientSecretCifrado), ...q })}`;
  const resp = await transporte("GET", url, { Accept: "application/json" }, null);
  const j = json<Resp<TokenApi>>(resp);
  if (resp.status !== 200 || !j || (j.code ?? 0) !== 0 || !j.data?.access_token) {
    throw new MarketplaceError(`o TikTok Shop recusou (HTTP ${resp.status}): ${detalhe(resp)}${q.grant_type === "authorized_code" ? ". O código vale poucos minutos e só uma vez; clique em Conectar de novo" : ""}`);
  }
  return { access: j.data.access_token, refresh: j.data.refresh_token ?? null, expiraEm: vence(j.data.access_token_expire_in, 7 * 86400), refreshExpiraEm: j.data.refresh_token_expire_in ? vence(j.data.refresh_token_expire_in, 30 * 86400) : null };
}

// ---------- pedidos

type LinhaTT = { id?: string; product_id: string; product_name?: string; sku_id: string; sku_name?: string; seller_sku?: string; sale_price?: string; original_price?: string; seller_discount?: string; display_status?: string; is_gift?: boolean };
type PedidoTT = {
  id: string; status: string; create_time: number; paid_time?: number; update_time?: number; user_id?: string; buyer_message?: string; cancel_reason?: string;
  cpf?: string; cpf_name?: string; buyer_email?: string; recipient_address?: { name?: string } | null; payment?: { total_amount?: string; sub_total?: string } | null;
  line_items?: LinhaTT[];
};

const PAGOS = new Set(["ON_HOLD", "AWAITING_SHIPMENT", "PARTIALLY_SHIPPING", "AWAITING_COLLECTION", "IN_TRANSIT", "DELIVERED", "COMPLETED"]);
const MARCAS: Record<string, string> = {
  AWAITING_COLLECTION: "aguardando a coleta (etiqueta e NF-e no Seller Center)", IN_TRANSIT: "enviado (em transporte)", DELIVERED: "entregue ao comprador", COMPLETED: "concluído",
};

/** Pedido do TikTok → pedido do motor. Linhas iguais (uma por unidade) viram um item com quantidade. */
export function traduzirPedidoTikTok(o: PedidoTT): PedidoNorm {
  const itens = new Map<string, ItemNorm>();
  for (const l of o.line_items ?? []) {
    if (l.display_status === "CANCELLED" && o.status !== "CANCELLED") continue;
    const preco = l.original_price != null ? n(l.original_price) - n(l.seller_discount) : n(l.sale_price);
    const k = `${l.product_id}|${l.sku_id}|${preco.toFixed(2)}`;
    const atual = itens.get(k);
    if (atual) atual.quantidade++;
    else itens.set(k, { anuncioId: String(l.product_id), variacaoId: String(l.sku_id), titulo: l.product_name ?? "Produto", variacao: l.sku_name && l.sku_name !== "Default" ? l.sku_name : null, sku: l.seller_sku?.trim() || null, quantidade: 1, precoUnit: Math.round(preco * 100) / 100 });
  }
  return {
    externoId: String(o.id), situacaoExterna: o.status, situacao: o.status === "CANCELLED" ? "CANCELADO" : PAGOS.has(o.status) ? "PAGO" : "AGUARDANDO_PAGAMENTO",
    criadoEm: deSeg(o.create_time) ?? new Date(), pagoEm: deSeg(o.paid_time),
    comprador: { id: o.user_id ? String(o.user_id) : null, apelido: null, nome: o.recipient_address?.name?.trim() || o.cpf_name || null, documento: o.cpf ?? null },
    itens: [...itens.values()], totalPago: o.payment?.total_amount != null ? n(o.payment.total_amount) : null, recado: o.buyer_message?.trim() || null,
    motivoCancelamento: o.cancel_reason ?? null, marcaHistorico: MARCAS[o.status] ?? null, dados: o,
  };
}

// ---------- produtos

type SkuTT = { id: string; seller_sku?: string; price?: { sale_price?: string; tax_exclusive_price?: string; amount?: string }; inventory?: { warehouse_id?: string; quantity?: number }[]; sales_attributes?: { name?: string; value_name?: string }[] };
type ProdutoTT = { id: string; title: string; status: string; skus?: SkuTT[]; main_images?: { urls?: string[]; thumb_urls?: string[] }[]; category_chains?: { id: string; is_leaf?: boolean }[]; sales?: number };

export function statusAnuncioTikTok(s: string | null | undefined) {
  switch ((s ?? "").toUpperCase()) {
    case "ACTIVATE": case "LIVE": return "active";
    case "SELLER_DEACTIVATED": case "DRAFT": return "paused";
    case "PENDING": return "under_review";
    case "PLATFORM_DEACTIVATED": case "FREEZE": case "FAILED": return "inactive";
    case "DELETED": return "closed";
    default: return s ? s.toLowerCase() : null;
  }
}

const precoSku = (s: SkuTT) => n(s.price?.sale_price ?? s.price?.tax_exclusive_price ?? s.price?.amount);
const estoqueSku = (s: SkuTT) => (s.inventory ?? []).reduce((t, i) => t + n(i.quantity), 0);
const nomeSku = (s: SkuTT) => (s.sales_attributes ?? []).map((a) => a.value_name).filter(Boolean).join(" / ");

const armazens = new Map<string, { id: string; ate: number }>();

/** Armazém de venda padrão da loja (o estoque vai para ele). */
async function armazem(c: Conexao) {
  const k = c.r.contaId ?? "";
  const cache = armazens.get(k);
  if (cache && cache.ate > Date.now()) return cache.id;
  const d = await ok<{ warehouses?: { id: string; is_default?: boolean; type?: string; effect_status?: string }[] }>(c, "GET", `/logistics/${V}/warehouses`);
  const l = (d.warehouses ?? []).filter((w) => (w.type ?? "SALES_WAREHOUSE") === "SALES_WAREHOUSE" && (w.effect_status ?? "ENABLED") === "ENABLED");
  const w = l.find((x) => x.is_default) ?? l[0];
  if (!w) throw new MarketplaceError("A loja do TikTok Shop não tem armazém de venda ativo (Seller Center › Configurações › Armazéns)");
  armazens.set(k, { id: w.id, ate: Date.now() + 6 * 3600_000 });
  return w.id;
}

// ---------- devoluções

type DevolucaoTT = { return_id?: string; cancel_id?: string; order_id: string; return_status?: string; cancel_status?: string; return_type?: string; return_reason?: string; return_reason_text?: string; cancel_reason_text?: string; refund_amount?: { refund_total?: string } | null; create_time: number; update_time?: number };
const ABERTAS = new Set(["RETURN_OR_REFUND_REQUEST_PENDING", "AWAITING_BUYER_SHIP", "BUYER_SHIPPED_ITEM", "CANCELLATION_REQUEST_PENDING", "AWAITING_BUYER_RESPONSE"]);
const REEMBOLSADAS = new Set(["RETURN_OR_REFUND_REQUEST_SUCCESS", "RETURN_OR_REFUND_REQUEST_COMPLETE", "CANCELLATION_REQUEST_SUCCESS", "CANCELLATION_REQUEST_COMPLETE"]);

function traduzirDevolucao(d: DevolucaoTT): DevolucaoNorm {
  const cancel = !!d.cancel_id && !d.return_id;
  const situacao = (cancel ? d.cancel_status : d.return_status) ?? "";
  return {
    externoId: String(cancel ? d.cancel_id : d.return_id), pedidoExterno: d.order_id ? String(d.order_id) : null, tipo: cancel ? "cancellation" : "returns", situacao,
    aberta: ABERTAS.has(situacao), reembolsada: REEMBOLSADAS.has(situacao),
    motivo: (cancel ? d.cancel_reason_text : d.return_reason_text) ?? d.return_reason ?? null,
    detalhe: cancel ? "Cancelamento pedido pelo comprador" : d.return_type === "REFUND" ? "Só reembolso" : d.return_type === "RETURN_AND_REFUND" ? "Devolução e reembolso" : d.return_type ?? null,
    valor: d.refund_amount?.refund_total != null ? n(d.refund_amount.refund_total) : null, abertaEm: deSeg(d.create_time) ?? new Date(), atualizadaEm: deSeg(d.update_time ?? d.create_time) ?? new Date(), dados: d,
  };
}

async function paginar<T>(buscar: (token: string) => Promise<{ itens: T[]; proximo?: string | null }>, max = 100) {
  const out: T[] = [];
  let token = "";
  for (let i = 0; i < max; i++) {
    const r = await buscar(token);
    out.push(...r.itens);
    if (!r.proximo) break;
    token = r.proximo;
  }
  return out;
}

const pagina = (token: string, extra: Record<string, string | number> = {}) => ({ page_size: 50, ...(token ? { page_token: token } : {}), ...extra });

// ---------- o adaptador

export const adaptadorTikTok: AdaptadorMarketplace = {
  canal: "TIKTOK",

  linkAutorizacao(r, state) {
    const servico = String((r.extras as Record<string, unknown> | null)?.servicoId ?? "").trim();
    // aceita o número do serviço ou o link de autorização inteiro copiado do Partner Center
    if (/^https:\/\//.test(servico)) return `${servico}${servico.includes("?") ? "&" : "?"}state=${state}`;
    return `https://services.tiktokshop.com/open/authorize?${new URLSearchParams({ service_id: servico, state })}`;
  },

  lerRetorno(colado) {
    const s = colado.trim();
    if (!s) throw new MarketplaceError("Cole o endereço completo da página para onde o TikTok levou você (tem ?code=…)");
    let u: URL;
    try { u = new URL(/^https?:\/\//i.test(s) ? s : `https://x/?${s.replace(/^\?/, "")}`); } catch { throw new MarketplaceError("Endereço inválido: cole o endereço completo da página final"); }
    const code = u.searchParams.get("code");
    if (!code) throw new MarketplaceError("O endereço colado não tem o código (?code=…). Clique em Conectar de novo e copie o endereço da página final");
    return { code, state: u.searchParams.get("state") };
  },

  trocarCodigo: (r, code, transporte) => token(r, transporte, { auth_code: code, grant_type: "authorized_code" }),
  renovarToken: (r, refresh, transporte) => token(r, transporte, { refresh_token: refresh, grant_type: "refresh_token" }),

  async loja(c) {
    const d = await ok<{ shops?: { id: string; name?: string; region?: string; cipher: string }[] }>(c, "GET", `/authorization/${V}/shops`, {}, undefined, true);
    const lojas = d.shops ?? [];
    const s = lojas.find((x) => x.region === "BR") ?? lojas[0];
    if (!s) throw new MarketplaceError("O TikTok Shop não devolveu nenhuma loja autorizada: autorize com a conta da loja do Brasil");
    c.extras.cipher = s.cipher;
    return { contaId: String(s.id), contaNome: s.name || `Loja ${s.id}`, extras: { cipher: s.cipher, regiao: s.region ?? "" } };
  },

  async pedidosAlterados(c, de, ate) {
    const l = await paginar(async (t) => {
      const d = await ok<{ orders?: PedidoTT[]; next_page_token?: string }>(c, "POST", `/order/${V}/orders/search`, pagina(t, { sort_field: "update_time", sort_order: "ASC" }), { update_time_ge: seg(de), update_time_lt: seg(ate) });
      return { itens: d.orders ?? [], proximo: d.next_page_token };
    });
    return l.map(traduzirPedidoTikTok);
  },

  async pedidos(c, ids) {
    const out: PedidoNorm[] = [];
    for (let i = 0; i < ids.length; i += 50) {
      const d = await ok<{ orders?: PedidoTT[] }>(c, "GET", `/order/${V}/orders`, { ids: ids.slice(i, i + 50).join(",") });
      out.push(...(d.orders ?? []).map(traduzirPedidoTikTok));
    }
    return out;
  },

  async repasses(c, de, ate) {
    type Extrato = { id: string; statement_time: number; payment_status?: string };
    type Transacao = { order_id?: string; type?: string; settlement_amount?: string; revenue_amount?: string; fee_amount?: string; shipping_cost_amount?: string; adjustment_amount?: string; affiliate_commission_amount?: string };
    const extratos = await paginar(async (t) => {
      const d = await ok<{ statements?: Extrato[]; next_page_token?: string }>(c, "GET", `/finance/${V}/statements`, pagina(t, { sort_field: "statement_time", statement_time_ge: seg(de), statement_time_lt: seg(ate) }));
      return { itens: d.statements ?? [], proximo: d.next_page_token };
    }, 40);
    const porPedido = new Map<string, RepasseNorm>();
    for (const e of extratos.filter((x) => x.payment_status !== "FAILED")) {
      const trans = await paginar(async (t) => {
        const d = await ok<{ statement_transactions?: Transacao[]; next_page_token?: string }>(c, "GET", `/finance/${V}/statements/${e.id}/statement_transactions`, pagina(t, { sort_field: "order_create_time" }));
        return { itens: d.statement_transactions ?? [], proximo: d.next_page_token };
      }, 40);
      for (const x of trans.filter((y) => y.order_id)) {
        const id = String(x.order_id);
        const atual = porPedido.get(id) ?? { externoId: id, liquido: 0, liberadoEm: deSeg(e.statement_time) ?? new Date(), detalhe: [] };
        atual.liquido = Math.round((atual.liquido + n(x.settlement_amount)) * 100) / 100;
        for (const [rotulo, v] of [["tarifas do TikTok", x.fee_amount], ["frete", x.shipping_cost_amount], ["afiliado", x.affiliate_commission_amount], ["ajuste", x.adjustment_amount]] as const) {
          if (n(v)) atual.detalhe.push({ rotulo, valor: n(v) });
        }
        porPedido.set(id, atual);
      }
    }
    return [...porPedido.values()];
  },

  async anuncios(c) {
    const lista = await paginar(async (t) => {
      const d = await ok<{ products?: ProdutoTT[]; next_page_token?: string }>(c, "POST", `/product/${V}/products/search`, pagina(t, { page_size: 100 }), {});
      return { itens: d.products ?? [], proximo: d.next_page_token };
    }, 50);
    const out: AnuncioNorm[] = [];
    for (const p0 of lista.filter((x) => x.status !== "DELETED")) {
      // o detalhe traz as fotos e o nome das variações (a busca não traz); loja grande fica só com a busca
      const p = lista.length <= 300 ? await ok<ProdutoTT>(c, "GET", `/product/${V}/products/${p0.id}`).catch(() => p0) : p0;
      const skus = p.skus?.length ? p.skus : p0.skus ?? [];
      for (const s of skus) {
        const v = nomeSku(s);
        out.push({
          anuncioId: String(p0.id), variacaoId: String(s.id), titulo: `${p.title ?? p0.title}${skus.length > 1 && v ? ` · ${v}` : ""}`, sku: s.seller_sku?.trim() || null,
          status: statusAnuncioTikTok(p.status ?? p0.status), preco: precoSku(s), estoque: estoqueSku(s), imagem: p.main_images?.[0]?.thumb_urls?.[0] ?? p.main_images?.[0]?.urls?.[0] ?? null,
          categoriaId: p.category_chains?.find((x) => x.is_leaf)?.id ?? null, permalink: `https://shop.tiktok.com/view/product/${p0.id}?region=BR`,
        });
      }
    }
    return out;
  },

  async alterarPreco(c, a, preco) {
    await ok(c, "POST", `/product/${V}/products/${a.anuncioId}/prices/update`, {}, { skus: [{ id: a.variacaoId, price: { amount: preco.toFixed(2), currency: "BRL" } }] });
  },

  async pausar(c, anuncioId, pausar) {
    await ok(c, "POST", `/product/${V}/products/${pausar ? "deactivate" : "activate"}`, {}, { product_ids: [anuncioId] });
  },

  async enviarEstoque(c, a, qtd) {
    const w = await armazem(c);
    await ok(c, "POST", `/product/${V}/products/${a.anuncioId}/inventory/update`, {}, { skus: [{ id: a.variacaoId, inventory: [{ warehouse_id: w, quantity: Math.max(0, Math.floor(qtd)) }] }] });
  },

  async categorias(c, titulo) {
    const d = await ok<{ leaf_category_id?: string; categories?: { id: string; name: string; level?: number; is_leaf?: boolean }[] }>(c, "POST", `/product/${V}/categories/recommend`, {}, { product_title: titulo.slice(0, 255) });
    if (!d.leaf_category_id) return [];
    const caminho = (d.categories ?? []).sort((a, b) => n(a.level) - n(b.level)).map((x) => x.name).join(" › ");
    return [{ id: String(d.leaf_category_id), nome: caminho || String(d.leaf_category_id) }];
  },

  async atributos(c, categoriaId) {
    const d = await ok<{ attributes?: { id: string; name: string; type?: string; is_requried?: boolean; is_required?: boolean; values?: { id: string; name: string }[] }[] }>(c, "GET", `/product/${V}/categories/${categoriaId}/attributes`);
    return (d.attributes ?? []).filter((a) => (a.type ?? "PRODUCT_PROPERTY") === "PRODUCT_PROPERTY").map((a): AtributoNorm => ({
      id: String(a.id), nome: a.name, obrigatorio: !!(a.is_requried ?? a.is_required), valores: (a.values ?? []).slice(0, 300).map((v) => ({ id: String(v.id), nome: v.name })),
    }));
  },

  async publicar(c, d, p, attrs) {
    const imagens: { uri: string }[] = [];
    for (const f of p.fotos) {
      const form = new FormData();
      form.append("data", new Blob([f.dados as BlobPart], { type: f.tipo }), f.nome);
      form.append("use_case", "MAIN_IMAGE");
      try {
        const r = await ok<{ uri?: string }>(c, "POST", `/product/${V}/images/upload`, {}, form, true);
        if (r.uri) imagens.push({ uri: r.uri });
      } catch { /* foto recusada: segue com as outras */ }
    }
    if (!imagens.length) throw new MarketplaceError("O TikTok Shop não aceitou as fotos do produto (use JPG ou PNG, de 300×300 a 20000×20000, até 5 MB)");
    const w = await armazem(c);
    const descricao = (d.descricao.trim() || p.nome).split(/\n+/).map((l) => `<p>${l.replace(/[<>&]/g, (x) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[x]!)}</p>`).join("");
    const product_attributes = Object.entries(d.atributos).filter(([, v]) => v?.trim()).map(([id, v]) => {
      const a = attrs.find((x) => x.id === id);
      const val = a?.valores.find((x) => x.id === v || x.nome.toLowerCase() === v.trim().toLowerCase());
      return { id, values: [val ? { id: val.id } : { name: v.trim() }] };
    });
    const corpo = {
      title: d.titulo.trim().slice(0, 255), description: descricao.slice(0, 10000), category_id: d.categoriaId, main_images: imagens.slice(0, 9),
      package_weight: { value: Math.max(0.01, p.pesoKg).toFixed(3), unit: "KILOGRAM" },
      ...(p.medidas ? { package_dimensions: { length: String(Math.max(1, Math.ceil(p.medidas.comprimento))), width: String(Math.max(1, Math.ceil(p.medidas.largura))), height: String(Math.max(1, Math.ceil(p.medidas.altura))), unit: "CENTIMETER" } } : {}),
      skus: [{ seller_sku: p.codigo, price: { amount: d.preco.toFixed(2), currency: "BRL" }, inventory: [{ warehouse_id: w, quantity: Math.max(0, Math.floor(d.quantidade)) }], ...(p.gtin ? { identifier_code: { code: p.gtin, type: p.gtin.length === 13 ? "EAN" : p.gtin.length === 12 ? "UPC" : "GTIN" } } : {}) }],
      ...(product_attributes.length ? { product_attributes } : {}),
      is_cod_allowed: false,
    };
    const r = await ok<{ product_id?: string }>(c, "POST", `/product/${V}/products`, {}, corpo);
    if (!r.product_id) throw new MarketplaceError("O TikTok Shop não devolveu o número do anúncio criado: confira no Seller Center");
    return { anuncioId: String(r.product_id), status: "under_review" };
  },

  async conversas(c) {
    const resp = await chamar(c, "GET", `/customer_service/${V}/conversations`, { page_size: 20 });
    const j = json<Resp<{ conversations?: { id: string; unread_count?: number; participants?: { user_id?: string; role?: string }[] }[] }>>(resp);
    if (resp.status !== 200 || !j || (j.code ?? 0) !== 0) return { semPermissao: j?.message || `HTTP ${resp.status}` };
    return (j.data?.conversations ?? []).map((x): ConversaNorm => ({
      conversaId: String(x.id), naoLidas: n(x.unread_count), compradorId: String(x.participants?.find((p) => (p.role ?? "").toUpperCase() === "BUYER")?.user_id ?? ""),
    })).filter((x) => x.compradorId);
  },

  async enviarMensagem(c, compradorId, texto) {
    const conv = await ok<{ conversation_id?: string }>(c, "POST", `/customer_service/${V}/conversations`, {}, { buyer_user_id: compradorId });
    if (!conv.conversation_id) throw new MarketplaceError("O TikTok Shop não abriu a conversa com o comprador");
    await ok(c, "POST", `/customer_service/${V}/conversations/${conv.conversation_id}/messages`, {}, { type: "TEXT", content: JSON.stringify({ content: texto }) });
  },

  async devolucoes(c, de, ate) {
    const corpo = { create_time_ge: seg(de), create_time_lt: seg(ate) };
    const devol = await paginar(async (t) => {
      const d = await ok<{ return_orders?: DevolucaoTT[]; next_page_token?: string }>(c, "POST", `/return_refund/${V}/returns/search`, pagina(t), corpo);
      return { itens: d.return_orders ?? [], proximo: d.next_page_token };
    }, 20);
    const cancel = await paginar(async (t) => {
      const d = await ok<{ cancellations?: DevolucaoTT[]; next_page_token?: string }>(c, "POST", `/return_refund/${V}/cancellations/search`, pagina(t), corpo);
      return { itens: d.cancellations ?? [], proximo: d.next_page_token };
    }, 20).catch(() => [] as DevolucaoTT[]);
    return [...devol, ...cancel].map(traduzirDevolucao);
  },

  async aceitarDevolucao(c, d) {
    const chave = randomBytes(8).toString("hex");
    if (d.tipo === "cancellation") { await ok(c, "POST", `/return_refund/${V}/cancellations/${d.externoId}/approve`, { idempotency_key: chave }, {}); return; }
    const x = (d.dados ?? {}) as DevolucaoTT;
    const decisao = x.return_status === "BUYER_SHIPPED_ITEM" ? "APPROVE_RECEIVED_PACKAGE" : x.return_type === "REFUND" ? "APPROVE_REFUND" : "APPROVE_RETURN";
    await ok(c, "POST", `/return_refund/${V}/returns/${d.externoId}/approve`, { idempotency_key: chave }, { decision: decisao });
  },

  async promocoes(c) {
    type Atividade = { id: string; title?: string; activity_type?: string; begin_time?: number; end_time?: number; status?: string };
    type ProdPromo = { id: string; activity_price?: { amount?: string }; activity_price_amount?: string; skus?: { id: string; activity_price?: { amount?: string }; activity_price_amount?: string }[] };
    const out: PromocaoNorm[] = [];
    for (const status of ["ONGOING", "NOT_START"]) {
      const atividades = await paginar(async (t) => {
        const d = await ok<{ activities?: Atividade[]; next_page_token?: string }>(c, "POST", `/promotion/${V}/activities/search`, {}, { status, page_size: 50, ...(t ? { page_token: t } : {}) });
        return { itens: d.activities ?? [], proximo: d.next_page_token };
      }, 10);
      for (const a of atividades) {
        const det = await ok<{ products?: ProdPromo[] }>(c, "GET", `/promotion/${V}/activities/${a.id}`);
        for (const p of det.products ?? []) {
          const precos = [dinheiro(p.activity_price ?? p.activity_price_amount), ...(p.skus ?? []).map((s) => dinheiro(s.activity_price ?? s.activity_price_amount))].filter((x) => x > 0);
          out.push({
            promocaoId: String(a.id), nome: a.title ?? null, tipo: a.activity_type ?? "FIXED_PRICE", inicio: deSeg(a.begin_time), fim: deSeg(a.end_time), noAr: status === "ONGOING",
            anuncioId: String(p.id), precoOriginal: null, precoPromo: precos.length ? Math.min(...precos) : null,
          });
        }
      }
    }
    return out;
  },

  async criarPromocao(c, d) {
    const porVariacao = d.variacoes.length > 1;
    const nova = await ok<{ activity_id?: string }>(c, "POST", `/promotion/${V}/activities`, {}, {
      title: d.nome, activity_type: "FIXED_PRICE", begin_time: seg(d.inicio), end_time: seg(d.fim), product_level: porVariacao ? "VARIATION" : "PRODUCT",
    });
    if (!nova.activity_id) throw new MarketplaceError("O TikTok Shop não devolveu o número da promoção criada");
    const preco = d.preco.toFixed(2);
    const limite = d.limite > 0 ? d.limite : -1;
    const produto = porVariacao
      ? { id: d.anuncioId, skus: d.variacoes.map((v) => ({ id: v, activity_price_amount: preco, quantity_limit: -1, quantity_per_user: limite })) }
      : { id: d.anuncioId, activity_price_amount: preco, quantity_limit: -1, quantity_per_user: limite };
    try {
      await ok(c, "PUT", `/promotion/${V}/activities/${nova.activity_id}/products`, {}, { activity_id: nova.activity_id, products: [produto] });
    } catch (e) {
      await ok(c, "POST", `/promotion/${V}/activities/${nova.activity_id}/deactivate`, {}, {}).catch(() => null);
      throw new MarketplaceError(`O TikTok Shop não aceitou o produto na promoção: ${e instanceof Error ? e.message : String(e)}`);
    }
    return { promocaoId: String(nova.activity_id) };
  },

  async sairPromocao(c, promocaoId, anuncioId) {
    await ok(c, "DELETE", `/promotion/${V}/activities/${promocaoId}/products`, {}, { product_ids: [anuncioId] });
  },

  notificacao(r, cabecalhos, corpoCru) {
    const assinatura = cabecalhos.get("authorization") ?? "";
    const esperado = assinarAvisoTikTok(r.clientId, decifrar(r.clientSecretCifrado), corpoCru);
    if (!assinatura || assinatura.length !== esperado.length || !timingSafeEqual(Buffer.from(assinatura), Buffer.from(esperado))) return null;
    let j: { type?: number; shop_id?: string | number; data?: { order_id?: string } } = {};
    try { j = JSON.parse(corpoCru); } catch { return { tipo: "corpo inválido" }; }
    if (r.contaId && j.shop_id != null && String(j.shop_id) !== r.contaId) return { outraLoja: true };
    // 1 = situação do pedido; 2/11/12 = cancelamento e devolução; 13/14 = conversa e mensagem nova
    if (j.type === 1 && j.data?.order_id) return { pedido: String(j.data.order_id) };
    if ([2, 11, 12, 13, 14].includes(Number(j.type))) return { atendimento: true };
    return { tipo: `tipo ${j.type ?? "?"}` };
  },
};
