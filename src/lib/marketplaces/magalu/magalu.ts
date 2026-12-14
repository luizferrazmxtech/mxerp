import type { IntegracaoMarketplace } from "@prisma/client";
import { assinarLink, decifrar } from "@/lib/seguranca/segredos";
import type { RespostaHttp, TransporteHttp } from "../mercadolivre";
import {
  MarketplaceError, json, type AdaptadorMarketplace, type AnuncioNorm, type AtributoNorm, type CategoriaNorm, type Conexao, type ItemNorm, type PedidoNorm, type PromocaoNorm,
  type RepasseNorm, type Tokens,
} from "../motor/adaptador";

/**
 * Magalu (Open API do Magalu Marketplace) para o motor dos marketplaces.
 *
 *  - Login pelo ID Magalu (id.magalu.com): o app (client) é criado no ID Magalu com os escopos; a pessoa entra com a
 *    conta de vendedor, escolhe a loja (choose_tenants) e volta para o ERP com ?code=… (vale 10 minutos). O access
 *    token vale 2 horas e o refresh token só pode ser usado uma vez (o motor guarda o novo a cada renovação).
 *  - Dinheiro vem em inteiro com "normalizer" (100 = centavos).
 *  - Pedidos: /seller/v1/orders pelo código do pedido. Repasse: análise financeira por pedido (transações de crédito
 *    e débito); a Magalu não dá a data do depósito, então vale a data da última transação quando todas estão
 *    "concluded" (paga ao vendedor).
 *  - Anúncio = SKU do portfólio. Preço e estoque vão por PATCH com o canal da loja (guardado na conexão).
 *  - Publicar: SKU novo no portfólio (categoria, atributos de variação e ficha técnica da categoria), depois preço e
 *    estoque. As fotos vão por endereço: o MXERP gera um link assinado de cada foto (/api/marketplaces/foto/…), no
 *    mesmo domínio da URL de redirecionamento, e a Magalu baixa de lá.
 *  - Promoção = "Preço Promocional" (absolute_discount) de autosserviço, criada só para o SKU.
 *  - Sem webhook simples (os tópicos exigem inscrição por tópico e não dizem o pedido de forma estável): o MXERP
 *    busca de hora em hora.
 */

export const HOST_MAGALU = "https://api.magalu.com";
export const ID_MAGALU = "https://id.magalu.com";
export const ESCOPOS_MAGALU = [
  "open:order-order-seller:read", "open:order-delivery-seller:read", "open:order-invoice-seller:read",
  "open:portfolio-skus-seller:read", "open:portfolio-skus-seller:write", "open:portfolio-prices-seller:read", "open:portfolio-prices-seller:write",
  "open:portfolio-stocks-seller:read", "open:portfolio-stocks-seller:write", "open:order-financial-report-seller:read",
  "open:promotion-promotions-seller:read", "open:promotion-skus-seller:read",
].join(" ");

const n = (v: unknown) => { const x = Number(v ?? 0); return Number.isFinite(x) ? x : 0; };
const arred = (v: number) => Math.round(v * 100) / 100;
const data = (s: string | null | undefined) => (s ? new Date(s) : null);
const espera = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const centavos = (v: number) => Math.round(v * 100);
type Valor = { value?: number; total?: number; normalizer?: number; currency?: string } | null | undefined;
/** valor normalizado (inteiro ÷ normalizer) */
const reais = (v: Valor, campo: "value" | "total" = "value") => (v ? n(v[campo]) / (n(v.normalizer) || 100) : 0);
/** a Magalu às vezes devolve objeto, às vezes lista de um item */
const um = <T>(x: T | T[] | null | undefined): T | undefined => (Array.isArray(x) ? x[0] : x ?? undefined);

// ---------- chamadas

const detalhe = (r: RespostaHttp) => {
  const j = json<{ message?: string; detail?: unknown; error?: string; error_description?: string; errors?: { message?: string }[] }>(r);
  const d = j?.detail;
  const txt = j?.message ?? j?.error_description ?? j?.errors?.[0]?.message ?? (Array.isArray(d) ? (d as { msg?: string }[]).map((x) => x.msg).filter(Boolean).join("; ") : typeof d === "string" ? d : null) ?? j?.error;
  return txt || r.corpo.slice(0, 300);
};

type Metodo = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Query = Record<string, string | number | string[] | undefined>;

/** Chamada à Open API: renova o token se a Magalu recusar e espera um pouco se passar do limite de chamadas. */
async function chamar(c: Conexao, metodo: Metodo, caminho: string, query: Query = {}, corpo?: unknown): Promise<RespostaHttp> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (Array.isArray(v)) for (const x of v) q.append(k, x);
    else if (v !== undefined && v !== "") q.set(k, String(v));
  }
  const url = `${c.extras.host || HOST_MAGALU}${caminho}${q.size ? `?${q}` : ""}`;
  const b = corpo === undefined ? null : JSON.stringify(corpo);
  const ir = async () => c.transporte(metodo, url, { Authorization: `Bearer ${await c.token()}`, Accept: "application/json", ...(b ? { "Content-Type": "application/json" } : {}) }, b);
  let resp = await ir();
  if (resp.status === 401) {
    await c.renovar();
    resp = await ir();
  }
  for (let i = 0; resp.status === 429 && i < 3; i++) {
    await espera(2000 * (i + 1));
    resp = await ir();
  }
  return resp;
}

async function ok<T>(c: Conexao, metodo: Metodo, caminho: string, query: Query = {}, corpo?: unknown): Promise<T> {
  const resp = await chamar(c, metodo, caminho, query, corpo);
  if (resp.status === 429) throw new MarketplaceError(`Magalu: limite de chamadas atingido (${caminho}). Tente de novo em alguns minutos`);
  if (resp.status === 403) throw new MarketplaceError(`Magalu: o app não tem permissão para ${caminho}. Confira os escopos do app no ID Magalu e conecte de novo`);
  if (resp.status < 200 || resp.status >= 300) throw new MarketplaceError(`Magalu: ${caminho} (HTTP ${resp.status}): ${detalhe(resp)}`);
  return (json<T>(resp) ?? ({} as T));
}

type Pagina<T> = { results?: T[]; meta?: { page?: { count?: number; offset?: number; limit?: number } } };

/** Lista paginada por _offset/_limit (para quando a página volta incompleta ou chega no total). */
async function todas<T>(c: Conexao, caminho: string, query: Query = {}, max = 100, limite = 100): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0, offset = 0; i < max; i++) {
    const d = await ok<Pagina<T>>(c, "GET", caminho, { ...query, _limit: limite, _offset: offset });
    const l = d.results ?? [];
    out.push(...l);
    offset += l.length;
    const total = d.meta?.page?.count;
    if (l.length < limite || (total != null && offset >= total)) break;
  }
  return out;
}

// ---------- tokens (ID Magalu)

async function tokenMagalu(r: IntegracaoMarketplace, transporte: TransporteHttp, corpo: Record<string, string>, comoJson: boolean): Promise<Tokens> {
  const dados = { ...corpo, client_id: r.clientId, client_secret: decifrar(r.clientSecretCifrado) };
  const resp = comoJson
    ? await transporte("POST", `${ID_MAGALU}/oauth/token`, { "Content-Type": "application/json", Accept: "application/json" }, JSON.stringify(dados))
    : await transporte("POST", `${ID_MAGALU}/oauth/token`, { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, new URLSearchParams(dados).toString());
  const j = json<{ access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string }>(resp);
  if (resp.status !== 200 || !j?.access_token) {
    throw new MarketplaceError(`a Magalu recusou o acesso (HTTP ${resp.status}): ${j?.error_description ?? j?.error ?? resp.corpo.slice(0, 200)}. Confira o Client ID/Secret e clique em Conectar de novo`);
  }
  return { access: j.access_token, refresh: j.refresh_token ?? null, expiraEm: new Date(Date.now() + (j.expires_in ?? 7200) * 1000) };
}

// ---------- pedidos

type ItemMagalu = { info?: { sku?: string; name?: string; id?: string }; quantity?: number; unit_price?: Valor; amounts?: { total?: number; normalizer?: number; discounts?: Valor[] } };
type EntregaMagalu = { id?: string; code?: string; status?: string; items?: ItemMagalu[]; returns?: { status?: string }[] };
export type PedidoMagalu = {
  id: string; code: string; status: string; purchased_at?: string; approved_at?: string | null; created_at?: string; updated_at?: string;
  customer?: { name?: string; document_number?: string; email?: string; customer_type?: string } | null;
  amounts?: { total?: number; normalizer?: number } | null;
  deliveries?: EntregaMagalu[];
};

const ENTREGA_PAGA = new Set(["approved", "invoiced", "shipped", "delivered", "finished"]);
const MARCAS: Record<string, string> = { invoiced: "nota fiscal enviada", shipped: "enviado", delivered: "entregue" };

/** Pedido da Magalu → pedido do motor. Preço do item = (preço × qtd − descontos) ÷ quantidade. */
export function traduzirPedidoMagalu(o: PedidoMagalu): PedidoNorm {
  const entregas = o.deliveries ?? [];
  const itens: ItemNorm[] = [];
  for (const e of entregas) {
    for (const i of e.items ?? []) {
      const qtd = n(i.quantity);
      if (qtd <= 0) continue;
      const desconto = (i.amounts?.discounts ?? []).reduce((t, d) => t + Math.abs(reais(d, "total")), 0);
      const sku = i.info?.sku?.trim() || null;
      const valor = reais(i.unit_price) * qtd - desconto;
      const igual = itens.find((x) => x.anuncioId === (sku ?? i.info?.id ?? ""));
      if (igual) { igual.precoUnit = arred((igual.precoUnit * igual.quantidade + valor) / (igual.quantidade + qtd)); igual.quantidade += qtd; continue; }
      itens.push({ anuncioId: sku ?? i.info?.id ?? "?", variacaoId: "", titulo: i.info?.name ?? "Produto", variacao: null, sku, quantidade: qtd, precoUnit: arred(valor / qtd) });
    }
  }
  const status = (o.status ?? "").toLowerCase();
  const cancelado = status === "cancelled" || (entregas.length > 0 && entregas.every((e) => e.status === "cancelled"));
  const pago = !cancelado && (status === "approved" || status === "finished" || entregas.some((e) => ENTREGA_PAGA.has(e.status ?? "")));
  const marca = ["delivered", "shipped", "invoiced"].find((s) => entregas.some((e) => e.status === s));
  const doc = o.customer?.document_number?.replace(/\D/g, "") || null;
  return {
    externoId: o.code, situacaoExterna: [status, ...entregas.map((e) => e.status)].filter(Boolean).join("/"),
    situacao: cancelado ? "CANCELADO" : pago ? "PAGO" : "AGUARDANDO_PAGAMENTO",
    criadoEm: data(o.purchased_at ?? o.created_at) ?? new Date(), pagoEm: pago ? data(o.approved_at ?? o.purchased_at) : null,
    comprador: { id: doc ?? o.customer?.email ?? null, apelido: null, nome: o.customer?.name?.trim() || null, documento: doc },
    itens, totalPago: o.amounts?.total != null ? arred(n(o.amounts.total) / (n(o.amounts.normalizer) || 100)) : null,
    recado: entregas.some((e) => (e.returns ?? []).length) ? "Tem pedido de devolução na Magalu" : null,
    motivoCancelamento: cancelado ? "cancelado na Magalu" : null, marcaHistorico: marca ? MARCAS[marca] : null, dados: o,
  };
}

// ---------- repasses (análise financeira)

type Transacao = { type?: "CREDIT" | "DEBIT" | "INFO"; category?: string; subcategory?: string; value?: number; normalizer?: number; status?: string; transaction_at?: string | null; created_at?: string | null; description?: string | null };
export type FinanceiroMagalu = { external_id?: string; extras?: { order_code?: string } | null; transactions?: Transacao[] };

const ROTULO: Record<string, string> = {
  COMMISSION: "comissão", FEE: "tarifas", FEES: "tarifas", SHIPPING_COST: "frete", SHIPPING_SHARE: "frete", SHIPPING_SUBSIDY: "frete", DISCOUNT: "promoção",
  PROMOTION: "promoção", TAXES: "impostos", REFUND: "devolução",
};

/** Análise financeira de um pedido → repasse (só quando todas as transações já foram pagas ao vendedor). */
export function repasseMagalu(f: FinanceiroMagalu): RepasseNorm | null {
  const externoId = f.external_id || f.extras?.order_code;
  const l = (f.transactions ?? []).filter((t) => t.type === "CREDIT" || t.type === "DEBIT");
  if (!externoId || !l.length || l.some((t) => (t.status ?? "").toLowerCase() !== "concluded")) return null;
  let liquido = 0, quando = 0;
  const detalhe: { rotulo: string; valor: number }[] = [];
  for (const t of l) {
    const v = Math.abs(n(t.value) / (n(t.normalizer) || 100)) * (t.type === "CREDIT" ? 1 : -1);
    liquido += v;
    quando = Math.max(quando, data(t.transaction_at ?? t.created_at)?.getTime() ?? 0);
    if (t.type === "DEBIT" || (t.category && t.category !== "SALE")) {
      const rotulo = ROTULO[t.category ?? ""] ?? "outras tarifas";
      const x = detalhe.find((d) => d.rotulo === rotulo);
      if (x) x.valor = arred(x.valor + v); else detalhe.push({ rotulo, valor: arred(v) });
    }
  }
  return { externoId, liquido: arred(liquido), liberadoEm: new Date(quando || Date.now()), detalhe };
}

// ---------- anúncios (portfólio)

export type SkuMagalu = {
  sku: string; title?: string; status?: string; active?: boolean; fulfillment?: boolean; channels?: { id?: string }[];
  images?: { reference?: string }[]; url_marketplace?: { channel?: string; url?: string }[]; category?: { id?: string } | null;
};
type PrecoMagalu = { channel?: { id?: string }; price?: number; list_price?: number; normalizer?: number };
type EstoqueMagalu = { channel?: { id?: string }; quantity?: number; type?: string };

/** Situação do SKU no padrão das telas (active / paused / under_review / inactive / closed). */
export function statusSkuMagalu(s: SkuMagalu) {
  const st = (s.status ?? "").toUpperCase();
  if (st === "DELETED" || st === "DELETING") return "closed";
  if (s.active === false) return "paused";
  if (st === "PUBLISHED") return "active";
  if (st === "UNDER_REVIEW") return "under_review";
  return "inactive";
}

/** Canal (vitrine) da loja: vem da conexão; se faltar, pergunta à Magalu. */
async function canalId(c: Conexao) {
  if (c.extras.canalId) return c.extras.canalId;
  const me = await ok<{ channel?: { id?: string } }>(c, "GET", "/seller/v1/portfolios/me");
  if (!me.channel?.id) throw new MarketplaceError("A Magalu não informou o canal da loja: conecte de novo");
  c.extras.canalId = me.channel.id;
  return me.channel.id;
}

const doCanal = <T extends { channel?: { id?: string } }>(l: T[], canal: string) => l.filter((x) => !x.channel?.id || x.channel.id === canal);
const sku = (s: string) => encodeURIComponent(s);

async function precos(c: Conexao, s: string) {
  return doCanal((await ok<Pagina<PrecoMagalu>>(c, "GET", `/seller/v1/portfolios/prices/${sku(s)}`)).results ?? [], await canalId(c));
}

async function anuncioDe(c: Conexao, s: SkuMagalu): Promise<AnuncioNorm> {
  const canal = await canalId(c);
  const p = (await precos(c, s.sku))[0];
  let estoque: number | null = null;
  if (!s.fulfillment) {
    const e = await chamar(c, "GET", `/seller/v1/portfolios/stocks/${sku(s.sku)}`);
    const l = doCanal(json<Pagina<EstoqueMagalu>>(e)?.results ?? [], canal).filter((x) => (x.type ?? "AVAILABLE") === "AVAILABLE");
    estoque = e.status === 200 ? l.reduce((t, x) => t + n(x.quantity), 0) : null;
  }
  return {
    anuncioId: s.sku, variacaoId: "", titulo: s.title ?? s.sku, sku: s.sku, status: statusSkuMagalu(s), preco: p ? n(p.price) / (n(p.normalizer) || 100) : 0, estoque,
    categoriaId: s.category?.id ?? null, imagem: s.images?.[0]?.reference ?? null, permalink: s.url_marketplace?.[0]?.url ?? null,
  };
}

// ---------- promoções

type PromoMagalu = { id: string; name?: string; status?: string; subscribed_at?: string | null; type?: { id?: string } | { id?: string }[]; validity?: { starts_at?: string; ends_at?: string } | { starts_at?: string; ends_at?: string }[] };
type SkuPromo = { sku: string; status?: string; price?: { original?: Valor; promotional?: Valor } | { original?: Valor; promotional?: Valor }[] };

// ---------- publicar

type AtributoMagalu = { id?: string; name: string; display_name?: string; required?: string; choices?: string[] | null; active?: boolean; type?: string };

/** Link público assinado de uma foto do produto (a Magalu baixa a imagem por endereço). */
export function linkFoto(base: string, fotoId: string) {
  return `${base}/api/marketplaces/foto/${encodeURIComponent(fotoId)}/${assinarLink("foto-produto", fotoId)}.jpg`;
}

/** Endereço do ERP visto de fora: o mesmo da URL de redirecionamento do app. */
function enderecoErp(c: Conexao) {
  try {
    const u = new URL(c.r.redirectUri);
    if (u.protocol === "https:") return u.origin;
  } catch { /* cai no erro */ }
  throw new MarketplaceError("Para publicar, a URL de redirecionamento precisa ser o endereço https do ERP (as fotos vão por esse endereço)");
}

/** Palavras do título para procurar categoria pelo nome (a Magalu só busca por nome, sem sugestão). */
const palavras = (t: string) => [...new Set(t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4))].slice(0, 5);

const textoSimples = (t: string) => t.replace(/<[^>]+>/g, " ").replace(/[ \t]+/g, " ").trim();

// ---------- o adaptador

export const adaptadorMagalu: AdaptadorMarketplace = {
  canal: "MAGALU",

  linkAutorizacao(r, state) {
    const escopos = String((r.extras as Record<string, unknown> | null)?.escopos ?? "").trim().replace(/[\s,]+/g, " ") || ESCOPOS_MAGALU;
    return `${ID_MAGALU}/login?${new URLSearchParams({ client_id: r.clientId, redirect_uri: r.redirectUri, scope: escopos, response_type: "code", choose_tenants: "true", state })}`;
  },

  lerRetorno(colado) {
    const s = colado.trim();
    if (!s) throw new MarketplaceError("Cole o endereço completo da página para onde a Magalu levou você (tem ?code=…)");
    let u: URL;
    try { u = new URL(/^https?:\/\//i.test(s) ? s : `https://x/?${s.replace(/^\?/, "")}`); } catch { throw new MarketplaceError("Endereço inválido: cole o endereço completo da página final"); }
    const code = u.searchParams.get("code");
    if (!code) throw new MarketplaceError("O endereço colado não tem o código (?code=…). Clique em Conectar de novo e copie o endereço da página final (o código vale 10 minutos)");
    return { code, state: u.searchParams.get("state") };
  },

  trocarCodigo: (r, code, transporte) => tokenMagalu(r, transporte, { grant_type: "authorization_code", code, redirect_uri: r.redirectUri }, true),
  renovarToken: (r, refresh, transporte) => tokenMagalu(r, transporte, { grant_type: "refresh_token", refresh_token: refresh }, false),

  async loja(c) {
    const me = await ok<{ tenant?: { id?: string }; channel?: { id?: string; name?: string }; seller?: { id?: string; name?: string } }>(c, "GET", "/seller/v1/portfolios/me");
    const id = me.seller?.id ?? me.tenant?.id;
    if (!id) throw new MarketplaceError("A Magalu não devolveu a loja autorizada: entre com a conta de vendedor e escolha a loja");
    if (me.channel?.id) c.extras.canalId = me.channel.id;
    return { contaId: String(id), contaNome: me.seller?.name || `Loja ${id}`, extras: { canalId: me.channel?.id ?? "", tenantId: me.tenant?.id ?? "" } };
  },

  async pedidosAlterados(c, de, ate) {
    const l = await todas<PedidoMagalu>(c, "/seller/v1/orders", { updated_at__gte: de.toISOString(), updated_at__lte: ate.toISOString() }, 50);
    return l.map(traduzirPedidoMagalu);
  },

  async pedidos(c, ids) {
    const out: PedidoNorm[] = [];
    for (const id of ids) {
      const resp = await chamar(c, "GET", `/seller/v1/orders/${encodeURIComponent(id)}`);
      if (resp.status === 404) continue;
      const j = json<PedidoMagalu>(resp);
      if (resp.status !== 200 || !j?.code) throw new MarketplaceError(`Magalu: pedido ${id} (HTTP ${resp.status}): ${detalhe(resp)}`);
      out.push(traduzirPedidoMagalu(j));
    }
    return out;
  },

  async repasses(c, de, ate) {
    // a Magalu aceita no máximo 15 dias por consulta
    const porPedido = new Map<string, RepasseNorm>();
    for (let ini = de.getTime(); ini < ate.getTime(); ini += 15 * 86400_000) {
      const fim = new Date(Math.min(ate.getTime(), ini + 15 * 86400_000 - 1000));
      const l = await todas<FinanceiroMagalu>(c, "/seller/v1/financial-analysis/orders", { updated_at__gte: new Date(ini).toISOString(), updated_at__lte: fim.toISOString() }, 50);
      for (const f of l) {
        const r = repasseMagalu(f);
        if (r && r.liberadoEm <= ate) porPedido.set(r.externoId, r);
      }
    }
    return [...porPedido.values()];
  },

  async anuncios(c) {
    const out: AnuncioNorm[] = [];
    for (const s of await todas<SkuMagalu>(c, "/seller/v1/portfolios/skus", {}, 200)) out.push(await anuncioDe(c, s));
    return out;
  },

  async alterarPreco(c, a, preco) {
    const atual = (await precos(c, a.anuncioId))[0];
    const de = atual ? n(atual.list_price) / (n(atual.normalizer) || 100) : 0;
    await ok(c, "PATCH", `/seller/v1/portfolios/prices/${sku(a.anuncioId)}`, {}, {
      channel: { id: await canalId(c) }, currency: "BRL", normalizer: 100, price: centavos(preco), list_price: centavos(Math.max(de, preco)),
    });
  },

  async pausar(c, anuncioId, pausar) {
    await ok(c, "PATCH", `/seller/v1/portfolios/skus/${sku(anuncioId)}`, {}, { active: !pausar });
  },

  async enviarEstoque(c, a, qtd) {
    const s = await ok<SkuMagalu>(c, "GET", `/seller/v1/portfolios/skus/${sku(a.anuncioId)}`);
    if (s.fulfillment) return; // estoque no centro de distribuição da Magalu
    await ok(c, "PATCH", `/seller/v1/portfolios/stocks/${sku(a.anuncioId)}`, {}, { channel: { id: await canalId(c) }, quantity: Math.max(0, Math.floor(qtd)), type: "AVAILABLE" });
  },

  async categorias(c, titulo) {
    const out = new Map<string, CategoriaNorm>();
    const termos = [titulo.trim().slice(0, 60), ...palavras(titulo)].filter((x) => x.length >= 3);
    for (const t of termos) {
      const r = await chamar(c, "GET", "/seller/v1/portfolios/categories", { name: t, _limit: 20 });
      if (r.status !== 200) continue;
      for (const x of json<Pagina<{ id: string; name: string; path?: string }>>(r)?.results ?? []) out.set(x.id, { id: x.id, nome: x.path || x.name });
      if (out.size >= 10) break;
    }
    return [...out.values()].slice(0, 15);
  },

  async atributos(c, categoriaId) {
    const ler = async (tipo: "attributes" | "datasheet") => todas<AtributoMagalu>(c, `/seller/v1/portfolios/categories/${encodeURIComponent(categoriaId)}/${tipo}`, {}, 10, 100);
    const conv = (pre: string) => (a: AtributoMagalu): AtributoNorm => ({
      id: `${pre}:${a.name}`, nome: `${a.display_name || a.name}${pre === "a" ? " (variação)" : ""}`, obrigatorio: (a.required ?? "").toLowerCase() === "required",
      valores: (a.choices ?? []).slice(0, 300).map((v) => ({ id: v, nome: v })),
    });
    const [attrs, ficha] = await Promise.all([ler("attributes"), ler("datasheet")]);
    return [...attrs.filter((a) => a.active !== false).map(conv("a")), ...ficha.filter((a) => a.active !== false).map(conv("f"))];
  },

  async publicar(c, d, p, attrs) {
    const base = enderecoErp(c);
    const canal = await canalId(c);
    const valor = (id: string, v: string) => {
      const a = attrs.find((x) => x.id === id);
      return a?.valores.find((x) => x.id === v || x.nome.toLowerCase() === v.trim().toLowerCase())?.nome ?? v.trim();
    };
    const pares = (pre: string) => Object.entries(d.atributos).filter(([id, v]) => id.startsWith(`${pre}:`) && v?.trim()).map(([id, v]) => ({ name: id.slice(pre.length + 1), value: valor(id, v) }));
    const marca = p.marca.trim() || Object.entries(d.atributos).find(([id]) => /^f:marca$/i.test(id))?.[1]?.trim() || "";
    if (!marca) throw new MarketplaceError(`O produto ${p.codigo} está sem marca: preencha o campo extra "Marca" do produto (a Magalu exige)`);
    if (!p.fotos.length) throw new MarketplaceError(`O produto ${p.codigo} não tem foto`);
    const gtin = p.gtin?.replace(/\D/g, "") || "";
    const m = p.medidas;
    const corpo = {
      sku: p.codigo, title: d.titulo.trim().slice(0, 150), description: textoSimples(d.descricao || p.nome).slice(0, 7000) || p.nome, brand: marca.slice(0, 60),
      category: { id: d.categoriaId }, channels: [{ id: canal }], condition: "NEW", type: "product", active: true, group: { id: p.codigo, main_variation: true },
      identifiers: gtin.length >= 8 ? [{ type: "ean", value: gtin }] : [], has_ean: gtin.length >= 8, attributes: pares("a"), datasheet: pares("f"),
      dimensions: [{
        name: "package", weight: { unit: "g", value: Math.max(1, Math.round(p.pesoKg * 1000)) },
        height: { unit: "cm", value: Math.max(1, m?.altura ?? 1) }, width: { unit: "cm", value: Math.max(1, m?.largura ?? 1) }, length: { unit: "cm", value: Math.max(1, m?.comprimento ?? 1) },
      }],
      images: p.fotos.slice(0, 30).map((f) => ({ reference: linkFoto(base, f.id), type: "image/jpeg" })), videos: [], podcasts: [], extra_data: [],
      ...(p.ncm ? { ncm: p.ncm.replace(/\D/g, "") } : {}), origin: [1, 2, 3, 6, 7, 8].includes(p.origem) ? "imported" : "national",
    };
    await ok(c, "POST", "/seller/v1/portfolios/skus", {}, corpo);
    const s = sku(p.codigo);
    await ok(c, "POST", `/seller/v1/portfolios/prices/${s}`, {}, { channel: { id: canal }, currency: "BRL", normalizer: 100, price: centavos(d.preco), list_price: centavos(d.preco) });
    await ok(c, "POST", `/seller/v1/portfolios/stocks/${s}`, {}, { channel: { id: canal }, quantity: Math.max(0, Math.floor(d.quantidade)), type: "AVAILABLE" });
    return { anuncioId: p.codigo, status: "under_review" };
  },

  async promocoes(c) {
    const agora = new Date();
    const lista = (await todas<PromoMagalu>(c, "/seller/v1/promotions", { status: ["active", "pending", "processing"] }, 20)).filter((p) => p.subscribed_at);
    const out: PromocaoNorm[] = [];
    for (const p of lista) {
      const v = um(p.validity);
      const inicio = data(v?.starts_at), fim = data(v?.ends_at);
      if (fim && fim < agora) continue;
      for (const s of await todas<SkuPromo>(c, `/seller/v1/promotions/${encodeURIComponent(p.id)}/skus`, {}, 20)) {
        if (["finished", "expired", "error", "suspended"].includes(s.status ?? "")) continue;
        const pr = um(s.price);
        out.push({
          promocaoId: p.id, nome: p.name ?? null, tipo: um(p.type)?.id ?? "promoção", inicio, fim, noAr: p.status === "active" && (!inicio || inicio <= agora),
          anuncioId: s.sku, precoOriginal: pr?.original ? reais(um(pr.original)) || null : null, precoPromo: pr?.promotional ? reais(um(pr.promotional)) || null : null,
        });
      }
    }
    return out;
  },

  async criarPromocao(c, d) {
    const canal = await canalId(c);
    const p = await ok<{ id?: string }>(c, "POST", "/seller/v1/promotions", {}, {
      name: d.nome, description: `Preço promocional criado pelo MXERP (${d.anuncioId})`, type: { id: "absolute_discount" }, scope: "seller_choice",
      channel: { id: canal }, validity: { starts_at: d.inicio.toISOString(), ends_at: d.fim.toISOString() },
    });
    if (!p.id) throw new MarketplaceError("A Magalu não devolveu o número da promoção criada");
    const id = encodeURIComponent(p.id);
    await ok(c, "PUT", `/seller/v1/promotions/${id}/skus/${sku(d.anuncioId)}`, {}, {
      channel: { id: canal }, price: { promotional: { currency: "BRL", normalizer: 100, value: centavos(d.preco) } }, ...(d.limite > 0 ? { inventory: { limit: d.limite } } : {}),
    });
    // adere à promoção (a adesão efetiva o SKU); se a Magalu já inscreveu a loja, confirma a alteração
    const ins = await chamar(c, "POST", `/seller/v1/promotions/${id}/subscriptions`, {}, { channel: { id: canal } });
    if (ins.status === 409) await ok(c, "POST", `/seller/v1/promotions/${id}/apply`);
    else if (ins.status < 200 || ins.status >= 300) throw new MarketplaceError(`Magalu: adesão à promoção (HTTP ${ins.status}): ${detalhe(ins)}`);
    return { promocaoId: p.id };
  },

  async sairPromocao(c, promocaoId, anuncioId) {
    const id = encodeURIComponent(promocaoId);
    const r = await chamar(c, "DELETE", `/seller/v1/promotions/${id}/skus/${sku(anuncioId)}`);
    if (r.status === 404) return;
    if (r.status < 200 || r.status >= 300) throw new MarketplaceError(`Magalu: tirar da promoção (HTTP ${r.status}): ${detalhe(r)}`);
    const ap = await chamar(c, "POST", `/seller/v1/promotions/${id}/apply`);
    if (ap.status >= 300 && ap.status !== 400) throw new MarketplaceError(`Magalu: confirmar a saída da promoção (HTTP ${ap.status}): ${detalhe(ap)}`);
  },

  notificacao() {
    return null; // sem webhook: busca de hora em hora
  },
};
