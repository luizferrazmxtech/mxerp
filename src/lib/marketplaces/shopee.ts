import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Prisma, type IntegracaoMarketplace } from "@prisma/client";
import { prisma } from "@/lib/db";
import { naLoja, LOJA_ATUAL } from "@/lib/empresa/loja";
import { cifrar, decifrar } from "@/lib/seguranca/segredos";
import { diaSP } from "@/lib/datas";
import { garantirPadroes } from "@/lib/financeiro/padroes";
import { alterarSituacaoPedido, salvarPedido } from "@/lib/vendas/pedidos";
import type { DadosOrcamento, LinhaProduto } from "@/lib/orcamentos/tipos";
import { produtoPorSku, situacaoCancelada, situacaoDaVenda, type RespostaHttp, type TransporteHttp } from "./mercadolivre";
import type { EtapaPedido } from "./tipos";
import { CANAL_SHOPEE, FAIXAS_PADRAO, HOST_SHOPEE_BR, faixasDe, faixasTexto, type FaixaTarifa } from "./tiposShopee";

/**
 * Shopee (Open Platform v2): pedidos viram vendas no MXERP e o repasse é baixado sozinho quando a Shopee libera.
 *
 *  1. Conexão: app do próprio Luiz em open.shopee.com (Partner ID + Partner Key). Cada chamada é assinada com
 *     HMAC-SHA256(partner_id + caminho + timestamp [+ access_token + shop_id]) usando a Partner Key. O access token
 *     dura 4 horas e é renovado pelo refresh token (30 dias; vem um novo a cada renovação). Tudo cifrado no banco.
 *  2. Pedido pago (qualquer situação depois de UNPAID) → venda na situação configurada, com uma conta a receber do
 *     valor dos itens que vence na previsão de repasse (data do pedido + "dias até o repasse" da configuração), na forma
 *     "Shopee". Produto ligado pelo SKU do anúncio ou da variação (= código, código de barras ou código da variação).
 *  3. Repasse (escrow) liberado: aparece no extrato de repasses (payment/get_escrow_list). A conta a receber é baixada
 *     na conta "Shopee" na data do repasse e a diferença para o valor repassado vira uma conta paga de
 *     "Tarifas de marketplace" (comissão, taxa de serviço/transação, cupons do vendedor e frete).
 *  4. Pedido cancelado antes do repasse → a venda vai para a situação de cancelamento. Depois do repasse, só avisa.
 *  NF-e e etiqueta continuam manuais (decisão do Luiz): o MXERP não envia nota nem gera etiqueta na Shopee.
 *
 * Tudo roda na empresa (CNPJ) ligada à Shopee: as vendas, o financeiro e o estoque são dela.
 */

export type DepsShopee = { transporte?: TransporteHttp; agora?: Date };

export class ShopeeError extends Error {}

const transporteFetch: TransporteHttp = async (metodo, url, headers, corpo) => {
  const r = await fetch(url, { method: metodo, headers, body: corpo ?? undefined, signal: AbortSignal.timeout(30_000) });
  return { status: r.status, corpo: await r.text() };
};

const D = (v: number) => new Prisma.Decimal(v.toFixed(2));
const arred = (v: number) => Math.round(v * 100) / 100;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const brlTxt = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const diaTxt = (d: Date) => d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
const so = (s: unknown) => String(s ?? "").replace(/\D/g, "");
const seg = (d: Date) => Math.floor(d.getTime() / 1000);
const deSeg = (s: number | null | undefined) => (s ? new Date(Number(s) * 1000) : null);

/** Assinatura das chamadas: HMAC-SHA256 hexadecimal com a Partner Key. */
export function assinarShopee(partnerKey: string, partnerId: string, caminho: string, ts: number, token = "", shopId = "") {
  return createHmac("sha256", partnerKey).update(`${partnerId}${caminho}${ts}${token}${shopId}`).digest("hex");
}

export function detalheShopee(r: RespostaHttp) {
  try {
    const j = JSON.parse(r.corpo) as { error?: string; message?: string; msg?: string };
    return [j.error, j.message ?? j.msg].filter(Boolean).join(": ") || r.corpo.slice(0, 300);
  } catch { return r.corpo.slice(0, 300); }
}

// ---------- tipos do que a API devolve (só o que usamos)

export type ItemPedidoShopee = {
  item_id: number | string; item_name: string; item_sku?: string | null; model_id?: number | string | null; model_name?: string | null; model_sku?: string | null;
  model_quantity_purchased: number; model_discounted_price?: number; model_original_price?: number;
};
export type PedidoShopee = {
  order_sn: string; order_status: string; create_time: number; update_time?: number; pay_time?: number | null;
  total_amount?: number; buyer_user_id?: number | string; buyer_username?: string; buyer_cpf_id?: string | null;
  recipient_address?: { name?: string } | null; item_list: ItemPedidoShopee[]; cancel_reason?: string | null; message_to_seller?: string | null;
};
export type RepasseShopee = { order_sn: string; payout_amount: number; escrow_release_time: number };
export type DetalheRepasse = {
  escrow_amount?: number; buyer_total_amount?: number; original_price?: number; commission_fee?: number; service_fee?: number; seller_transaction_fee?: number;
  actual_shipping_fee?: number; shopee_shipping_rebate?: number; buyer_paid_shipping_fee?: number; voucher_from_seller?: number; seller_discount?: number;
  reverse_shipping_fee?: number; seller_return_refund?: number;
};
/** O que o MXERP guarda do repasse em PedidoMarketplace.pagamentos. */
type InfoRepasse = { liberado?: boolean; repasse?: number; liberadoEm?: string | null; detalhe?: DetalheRepasse | null };

// ---------- configuração e conexão

export type ConfigShopeeTela = {
  conectado: boolean; ativo: boolean; partnerId: string; temKey: boolean; redirectUri: string; apiHost: string; shopId: string | null; shopNome: string | null;
  empresaId: string; contaBancariaId: string; situacaoVendaId: string; formaPagamentoId: string; canalVenda: string;
  importarDesde: string; cancelarAuto: boolean; sincronizarAuto: boolean; webhookToken: string | null;
  ultimaSincEm: Date | null; ultimaSincMsg: string | null; tokenExpiraEm: Date | null;
  impostoPct: string; embalagemCusto: string; outrosCustosPct: string; margemMinimaPct: string; sincronizarEstoque: boolean;
  diasLiberacao: string; faixas: string; tarifaExtraItem: string;
  ultimaAnaliseEm: Date | null; ultimaAnaliseMsg: string | null;
  avisoNumeros: string; avisoAtendimento: boolean; avisoDiario: boolean;
};

export async function integracaoShopee() {
  return prisma.integracaoMarketplace.findUnique({ where: { id: CANAL_SHOPEE } });
}

/** Faixas da tarifa da configuração (ou as da tabela padrão). */
export const faixasDaIntegracao = (r: IntegracaoMarketplace | null): FaixaTarifa[] => faixasDe(r?.faixasTarifa);

export async function configShopeeTela(): Promise<ConfigShopeeTela> {
  const r = await integracaoShopee();
  return {
    conectado: !!r?.refreshTokenCifrado, ativo: r?.ativo ?? true, partnerId: r?.clientId ?? "", temKey: !!r?.clientSecretCifrado, redirectUri: r?.redirectUri ?? "",
    apiHost: r?.apiHost ?? HOST_SHOPEE_BR, shopId: r?.contaId ?? null, shopNome: r?.contaNome ?? null, empresaId: r?.empresaId ?? "", contaBancariaId: r?.contaBancariaId ?? "",
    situacaoVendaId: r?.situacaoVendaId ?? "", formaPagamentoId: r?.formaPagamentoId ?? "", canalVenda: r?.canalVenda && r.canalVenda !== "Mercado Livre" ? r.canalVenda : "Shopee",
    importarDesde: r?.importarDesde ? iso(r.importarDesde) : "", cancelarAuto: r?.cancelarAuto ?? true, sincronizarAuto: r?.sincronizarAuto ?? true,
    webhookToken: r?.webhookToken ?? null, ultimaSincEm: r?.ultimaSincEm ?? null, ultimaSincMsg: r?.ultimaSincMsg ?? null, tokenExpiraEm: r?.tokenExpiraEm ?? null,
    impostoPct: r?.impostoPct != null ? String(Number(r.impostoPct)) : "", embalagemCusto: String(Number(r?.embalagemCusto ?? 0)), outrosCustosPct: String(Number(r?.outrosCustosPct ?? 0)),
    margemMinimaPct: String(Number(r?.margemMinimaPct ?? 10)), sincronizarEstoque: r?.sincronizarEstoque ?? false,
    diasLiberacao: String(r?.diasLiberacao ?? 10), faixas: faixasTexto(faixasDaIntegracao(r)), tarifaExtraItem: String(Number(r?.tarifaExtraItem ?? 0)),
    ultimaAnaliseEm: r?.ultimaAnaliseEm ?? null, ultimaAnaliseMsg: r?.ultimaAnaliseMsg ?? null,
    avisoNumeros: (r?.avisoNumeros ?? []).join(", "), avisoAtendimento: r?.avisoAtendimento ?? true, avisoDiario: r?.avisoDiario ?? true,
  };
}

export type DadosConfigShopee = {
  ativo: boolean; partnerId: string; partnerKey?: string; redirectUri: string; apiHost?: string; empresaId: string; contaBancariaId: string; situacaoVendaId: string;
  formaPagamentoId: string; canalVenda: string; importarDesde: string; cancelarAuto: boolean; sincronizarAuto: boolean;
  impostoPct?: string; embalagemCusto?: string; outrosCustosPct?: string; margemMinimaPct?: string; sincronizarEstoque?: boolean;
  diasLiberacao?: string; faixas?: string; tarifaExtraItem?: string;
  avisoNumeros?: string; avisoAtendimento?: boolean; avisoDiario?: boolean;
};

const numTxt = (v: string) => { const t = v.trim(); return Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t); };
const numCampo = (v: string | undefined, nome: string, opts: { vazioNulo?: boolean; max?: number } = {}) => {
  if (v == null) return undefined;
  if (!v.trim()) return opts.vazioNulo ? null : new Prisma.Decimal(0);
  const n = numTxt(v);
  if (!Number.isFinite(n) || n < 0 || (opts.max != null && n > opts.max)) throw new ShopeeError(`Valor inválido em "${nome}"`);
  return new Prisma.Decimal(n);
};

/** "a partir de; %; taxa fixa" por linha → faixas. Linha vazia é ignorada; o resto tem que estar certo. */
export function lerFaixas(txt: string): FaixaTarifa[] {
  const out: FaixaTarifa[] = [];
  for (const linha of txt.split(/\n+/).map((l) => l.trim()).filter(Boolean)) {
    const p = linha.split(";").map((x) => numTxt(x.replace(/[R$%\s]/g, "")));
    if (p.length !== 3 || p.some((x) => !Number.isFinite(x) || x < 0) || p[1] > 100) throw new ShopeeError(`Faixa de tarifa inválida: "${linha}". Use: a partir de; comissão %; taxa fixa (ex.: 80; 14; 16)`);
    out.push({ de: p[0], pct: p[1], fixa: p[2] });
  }
  if (!out.length) return FAIXAS_PADRAO;
  out.sort((a, b) => a.de - b.de);
  if (out[0].de !== 0) throw new ShopeeError("A primeira faixa de tarifa tem que começar em 0");
  return out;
}

export async function salvarConfigShopee(d: DadosConfigShopee) {
  const atual = await integracaoShopee();
  const partnerId = d.partnerId.trim();
  if (!/^\d{4,}$/.test(partnerId)) throw new ShopeeError("Informe o Partner ID do app (só números, como aparece em open.shopee.com › App Management)");
  const key = d.partnerKey?.trim();
  if (!key && !atual?.clientSecretCifrado) throw new ShopeeError("Informe a Partner Key (chave) do app");
  const redirectUri = d.redirectUri.trim();
  if (!/^https:\/\/\S+$/.test(redirectUri)) throw new ShopeeError("A URL de redirecionamento precisa começar com https:// (o domínio dela tem que ser o cadastrado no app da Shopee)");
  if (!d.importarDesde) throw new ShopeeError("Informe a partir de quando os pedidos viram venda (os anteriores você já lançou à mão)");
  const apiHost = (d.apiHost?.trim() || HOST_SHOPEE_BR).replace(/\/+$/, "");
  if (!/^https:\/\/[\w.-]+$/.test(apiHost)) throw new ShopeeError("Endereço da API inválido");
  const trocouApp = !!atual && (atual.clientId !== partnerId || (atual.apiHost ?? HOST_SHOPEE_BR) !== apiHost);
  let numeros: string[] | undefined;
  if (d.avisoNumeros !== undefined) {
    const { numeroWhatsapp } = await import("@/lib/whatsapp/mxchat");
    numeros = [];
    for (const b of d.avisoNumeros.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean)) {
      const n = numeroWhatsapp(b);
      if (!n) throw new ShopeeError(`Número de WhatsApp inválido para os avisos: "${b}" (use DDD + número)`);
      if (!numeros.includes(n)) numeros.push(n);
    }
  }
  let dias: number | undefined;
  if (d.diasLiberacao !== undefined) {
    dias = Math.round(numTxt(d.diasLiberacao || "10"));
    if (!Number.isFinite(dias) || dias < 0 || dias > 90) throw new ShopeeError("Dias até o repasse: de 0 a 90");
  }
  const dados = {
    ativo: d.ativo, clientId: partnerId, redirectUri, apiHost, empresaId: d.empresaId || null, contaBancariaId: d.contaBancariaId || null, situacaoVendaId: d.situacaoVendaId || null,
    formaPagamentoId: d.formaPagamentoId || null, canalVenda: d.canalVenda.trim() || "Shopee", importarDesde: new Date(`${d.importarDesde}T00:00:00-03:00`),
    cancelarAuto: d.cancelarAuto, sincronizarAuto: d.sincronizarAuto,
    ...(d.impostoPct !== undefined ? { impostoPct: numCampo(d.impostoPct, "Imposto", { vazioNulo: true, max: 100 }) } : {}),
    ...(d.embalagemCusto !== undefined ? { embalagemCusto: numCampo(d.embalagemCusto, "Embalagem") as Prisma.Decimal } : {}),
    ...(d.outrosCustosPct !== undefined ? { outrosCustosPct: numCampo(d.outrosCustosPct, "Outros custos", { max: 100 }) as Prisma.Decimal } : {}),
    ...(d.margemMinimaPct !== undefined ? { margemMinimaPct: numCampo(d.margemMinimaPct, "Margem mínima", { max: 100 }) as Prisma.Decimal } : {}),
    ...(d.tarifaExtraItem !== undefined ? { tarifaExtraItem: numCampo(d.tarifaExtraItem, "Taxa extra por item") as Prisma.Decimal } : {}),
    ...(d.faixas !== undefined ? { faixasTarifa: lerFaixas(d.faixas) as unknown as Prisma.InputJsonValue } : {}),
    ...(dias !== undefined ? { diasLiberacao: dias } : {}),
    ...(d.sincronizarEstoque !== undefined ? { sincronizarEstoque: d.sincronizarEstoque } : {}),
    ...(numeros ? { avisoNumeros: numeros } : {}),
    ...(d.avisoAtendimento !== undefined ? { avisoAtendimento: d.avisoAtendimento } : {}),
    ...(d.avisoDiario !== undefined ? { avisoDiario: d.avisoDiario } : {}),
    ...(key ? { clientSecretCifrado: cifrar(key) } : {}),
    ...(trocouApp ? { accessTokenCifrado: null, refreshTokenCifrado: null, tokenExpiraEm: null, contaId: null, contaNome: null } : {}),
  };
  await prisma.integracaoMarketplace.upsert({
    where: { id: CANAL_SHOPEE },
    create: { id: CANAL_SHOPEE, tipoAnuncioPadrao: "", ...dados, clientSecretCifrado: cifrar(key!), webhookToken: randomBytes(18).toString("base64url") },
    update: { ...dados, ...(atual?.webhookToken ? {} : { webhookToken: randomBytes(18).toString("base64url") }) },
  });
}

const hostDe = (r: IntegracaoMarketplace) => r.apiHost || HOST_SHOPEE_BR;

/** Link "Conectar com a Shopee": a pessoa entra na conta de vendedor e autoriza o app para a loja. */
export async function linkAutorizacaoShopee(agora = new Date()) {
  const r = await integracaoShopee();
  if (!r) throw new ShopeeError("Salve o Partner ID, a Partner Key e a URL de redirecionamento antes de conectar");
  const state = randomBytes(12).toString("hex");
  await prisma.integracaoMarketplace.update({ where: { id: CANAL_SHOPEE }, data: { estadoOauth: state } });
  const caminho = "/api/v2/shop/auth_partner";
  const ts = seg(agora);
  const redirect = `${r.redirectUri}${r.redirectUri.includes("?") ? "&" : "?"}state=${state}`;
  const q = new URLSearchParams({ partner_id: r.clientId, timestamp: String(ts), sign: assinarShopee(decifrar(r.clientSecretCifrado), r.clientId, caminho, ts), redirect });
  return `${hostDe(r)}${caminho}?${q}`;
}

/** Tira code e shop_id do endereço final (a Shopee volta com ?code=…&shop_id=…). */
export function extrairCodigoShopee(colado: string): { code: string; shopId: string; state: string | null } {
  const s = colado.trim();
  if (!s) throw new ShopeeError("Cole o endereço completo da página para onde a Shopee levou você (tem ?code=…&shop_id=…)");
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : `https://x/?${s.replace(/^\?/, "")}`); } catch { throw new ShopeeError("Endereço inválido: cole o endereço completo da página final"); }
  const code = u.searchParams.get("code"), shopId = u.searchParams.get("shop_id");
  if (!code) throw new ShopeeError("O endereço colado não tem o código (?code=…). Clique em Conectar de novo e copie o endereço da página final");
  if (!shopId) throw new ShopeeError("O endereço colado não tem a loja (shop_id=…). Autorize como loja (não como conta principal) e copie o endereço inteiro");
  return { code, shopId, state: u.searchParams.get("state") };
}

type TokenShopee = { access_token?: string; refresh_token?: string; expire_in?: number; error?: string; message?: string };

async function chamarPublica(r: IntegracaoMarketplace, transporte: TransporteHttp, caminho: string, corpo: Record<string, unknown>) {
  const ts = seg(new Date());
  const q = new URLSearchParams({ partner_id: r.clientId, timestamp: String(ts), sign: assinarShopee(decifrar(r.clientSecretCifrado), r.clientId, caminho, ts) });
  return transporte("POST", `${hostDe(r)}${caminho}?${q}`, { "Content-Type": "application/json", Accept: "application/json" }, JSON.stringify(corpo));
}

async function guardarToken(t: TokenShopee, extra: Prisma.IntegracaoMarketplaceUpdateInput = {}) {
  return prisma.integracaoMarketplace.update({
    where: { id: CANAL_SHOPEE },
    data: {
      accessTokenCifrado: cifrar(t.access_token!), ...(t.refresh_token ? { refreshTokenCifrado: cifrar(t.refresh_token) } : {}),
      tokenExpiraEm: new Date(Date.now() + Math.max(60, Number(t.expire_in ?? 14400) - 300) * 1000), ...extra,
    },
  });
}

/** Troca o código de autorização pelos tokens e lê o nome da loja. */
export async function conectarShopee(colado: string, deps: DepsShopee = {}) {
  const r = await integracaoShopee();
  if (!r) throw new ShopeeError("Salve a configuração do app antes de conectar");
  const { code, shopId, state } = extrairCodigoShopee(colado);
  if (state && r.estadoOauth && state !== r.estadoOauth) throw new ShopeeError("Este código é de um pedido de conexão antigo. Clique em Conectar de novo");
  const transporte = deps.transporte ?? transporteFetch;
  const resp = await chamarPublica(r, transporte, "/api/v2/auth/token/get", { code, shop_id: Number(shopId), partner_id: Number(r.clientId) });
  let t: TokenShopee = {};
  try { t = JSON.parse(resp.corpo) as TokenShopee; } catch { /* trata abaixo */ }
  if (resp.status !== 200 || t.error || !t.access_token) throw new ShopeeError(`A Shopee recusou a conexão (HTTP ${resp.status}): ${detalheShopee(resp)}. O código vale 10 minutos e só uma vez; clique em Conectar de novo`);
  await guardarToken(t, { contaId: shopId, estadoOauth: null });
  const sh = await ClienteShopee.criar(deps);
  // get_shop_info devolve os campos no nível de cima (não dentro de "response")
  let nome = `Loja ${shopId}`;
  try {
    const j = JSON.parse((await sh.chamar("GET", "/api/v2/shop/get_shop_info")).corpo) as { shop_name?: string; response?: { shop_name?: string } };
    nome = j.shop_name || j.response?.shop_name || nome;
  } catch { /* fica o nome genérico */ }
  await prisma.integracaoMarketplace.update({ where: { id: CANAL_SHOPEE }, data: { contaNome: nome } });
  return { shopId, shopNome: nome };
}

export async function desconectarShopee() {
  await prisma.integracaoMarketplace.update({ where: { id: CANAL_SHOPEE }, data: { accessTokenCifrado: null, refreshTokenCifrado: null, tokenExpiraEm: null, estadoOauth: null } });
}

/** Erros da Shopee que pedem token novo. */
const ERROS_TOKEN = /invalid_acce?ss_token|error_auth|invalid access_token|access_token.*expired/i;

/** Cliente da API da loja (chamadas assinadas com token e shop_id). */
export class ClienteShopee {
  private constructor(private r: IntegracaoMarketplace, private transporte: TransporteHttp) {}

  static async criar(deps: DepsShopee = {}) {
    const r = await integracaoShopee();
    if (!r?.refreshTokenCifrado || !r.contaId) throw new ShopeeError("A Shopee não está conectada (Vendas › Marketplaces › Shopee)");
    return new ClienteShopee(r, deps.transporte ?? transporteFetch);
  }

  get shopId() { return this.r.contaId!; }

  private async renovar() {
    const resp = await chamarPublica(this.r, this.transporte, "/api/v2/auth/access_token/get", { refresh_token: decifrar(this.r.refreshTokenCifrado!), shop_id: Number(this.r.contaId), partner_id: Number(this.r.clientId) });
    let t: TokenShopee = {};
    try { t = JSON.parse(resp.corpo) as TokenShopee; } catch { /* abaixo */ }
    if (resp.status !== 200 || t.error || !t.access_token) {
      // outro processo pode ter renovado ao mesmo tempo (o refresh token antigo deixa de valer): usa o que ele guardou
      const outro = await integracaoShopee();
      if (outro?.tokenExpiraEm && outro.accessTokenCifrado && outro.tokenExpiraEm > new Date() && outro.accessTokenCifrado !== this.r.accessTokenCifrado) { this.r = outro; return; }
      throw new ShopeeError(`Não foi possível renovar o acesso à Shopee (HTTP ${resp.status}): ${detalheShopee(resp)}. Conecte a loja de novo`);
    }
    this.r = await guardarToken(t);
  }

  private async token(forcar = false) {
    if (forcar || !this.r.accessTokenCifrado || !this.r.tokenExpiraEm || this.r.tokenExpiraEm <= new Date()) await this.renovar();
    return decifrar(this.r.accessTokenCifrado!);
  }

  private async url(caminho: string, params: Record<string, string | number | (string | number)[]>, forcar = false) {
    const token = await this.token(forcar);
    const ts = seg(new Date());
    const q = new URLSearchParams({
      partner_id: this.r.clientId, timestamp: String(ts), access_token: token, shop_id: this.shopId,
      sign: assinarShopee(decifrar(this.r.clientSecretCifrado), this.r.clientId, caminho, ts, token, this.shopId),
    });
    for (const [k, v] of Object.entries(params)) {
      if (Array.isArray(v)) for (const x of v) q.append(k, String(x)); else q.set(k, String(v));
    }
    return `${hostDe(this.r)}${caminho}?${q}`;
  }

  /** Chamada crua: GET com parâmetros ou POST com JSON (ou multipart, para as fotos). Renova o token uma vez se precisar. */
  async chamar(metodo: "GET" | "POST", caminho: string, params: Record<string, string | number | (string | number)[]> = {}, corpo?: unknown): Promise<RespostaHttp> {
    const multipart = typeof FormData !== "undefined" && corpo instanceof FormData;
    const headers = { Accept: "application/json", ...(metodo === "POST" && !multipart ? { "Content-Type": "application/json" } : {}) };
    const b = metodo === "GET" ? null : multipart ? (corpo as FormData) : JSON.stringify(corpo ?? {});
    let resp = await this.transporte(metodo, await this.url(caminho, params), headers, b);
    if (resp.status === 403 || resp.status === 401 || ERROS_TOKEN.test(resp.corpo.slice(0, 300))) resp = await this.transporte(metodo, await this.url(caminho, params, true), headers, b);
    return resp;
  }

  /** Devolve o campo "response" e transforma o erro da Shopee em ShopeeError. */
  async ok<T>(metodo: "GET" | "POST", caminho: string, params: Record<string, string | number | (string | number)[]> = {}, corpo?: unknown): Promise<T> {
    const resp = await this.chamar(metodo, caminho, params, corpo);
    let j: { error?: string; message?: string; response?: T } = {};
    try { j = JSON.parse(resp.corpo); } catch { throw new ShopeeError(`Resposta inválida da Shopee (${caminho}, HTTP ${resp.status})`); }
    if (resp.status !== 200 || j.error) throw new ShopeeError(`Shopee: ${caminho.replace("/api/v2/", "")} (HTTP ${resp.status}): ${detalheShopee(resp)}`);
    return (j.response ?? ({} as T));
  }

  get<T>(caminho: string, params: Record<string, string | number | (string | number)[]> = {}) { return this.ok<T>("GET", caminho, params); }
  post<T>(caminho: string, corpo: unknown) { return this.ok<T>("POST", caminho, {}, corpo); }
}

// ---------- pedidos e repasse na API

const CAMPOS_PEDIDO = "buyer_user_id,buyer_username,item_list,total_amount,pay_time,recipient_address,buyer_cpf_id,cancel_reason,message_to_seller";

/** Detalhe de pedidos (até 50 por chamada). */
export async function pedidosShopee(sh: ClienteShopee, sns: string[]): Promise<PedidoShopee[]> {
  const out: PedidoShopee[] = [];
  for (let i = 0; i < sns.length; i += 50) {
    const r = await sh.get<{ order_list?: PedidoShopee[] }>("/api/v2/order/get_order_detail", { order_sn_list: sns.slice(i, i + 50).join(","), response_optional_fields: CAMPOS_PEDIDO });
    out.push(...(r.order_list ?? []));
  }
  return out;
}

/** Nº dos pedidos alterados no período (a Shopee aceita no máximo 15 dias por consulta). */
async function pedidosAlterados(sh: ClienteShopee, de: Date, ate: Date) {
  const sns: string[] = [];
  for (let ini = de.getTime(); ini < ate.getTime(); ini += 15 * 86400_000) {
    const fim = Math.min(ate.getTime(), ini + 15 * 86400_000 - 1000);
    let cursor = "";
    for (let volta = 0; volta < 100; volta++) {
      const r = await sh.get<{ order_list?: { order_sn: string }[]; more?: boolean; next_cursor?: string }>("/api/v2/order/get_order_list", {
        time_range_field: "update_time", time_from: Math.floor(ini / 1000), time_to: Math.floor(fim / 1000), page_size: 100, cursor,
      });
      sns.push(...(r.order_list ?? []).map((o) => o.order_sn));
      if (!r.more || !r.next_cursor) break;
      cursor = r.next_cursor;
    }
  }
  return [...new Set(sns)];
}

/** Repasses liberados no período (extrato de escrow; até 14 dias por consulta). */
async function repassesLiberados(sh: ClienteShopee, de: Date, ate: Date) {
  const out: RepasseShopee[] = [];
  for (let ini = de.getTime(); ini < ate.getTime(); ini += 14 * 86400_000) {
    const fim = Math.min(ate.getTime(), ini + 14 * 86400_000 - 1000);
    for (let pag = 1; pag <= 50; pag++) {
      const r = await sh.get<{ escrow_list?: RepasseShopee[]; more?: boolean }>("/api/v2/payment/get_escrow_list", {
        release_time_from: Math.floor(ini / 1000), release_time_to: Math.floor(fim / 1000), page_size: 100, page_no: pag,
      });
      out.push(...(r.escrow_list ?? []));
      if (!r.more) break;
    }
  }
  return out;
}

/** Detalhe do repasse de um pedido (comissão, taxas, frete, cupons). Se a API não der, segue sem. */
export async function detalheRepasse(sh: ClienteShopee, sn: string): Promise<DetalheRepasse | null> {
  try {
    const r = await sh.get<{ order_income?: DetalheRepasse }>("/api/v2/payment/get_escrow_detail", { order_sn: sn });
    return r.order_income ?? null;
  } catch { return null; }
}

// ---------- vínculo anúncio → produto

const skuDoItem = (i: ItemPedidoShopee) => (i.model_sku ?? "").trim() || (i.item_sku ?? "").trim() || null;
export const variacaoShopee = (m: number | string | null | undefined) => (m != null && String(m) !== "0" ? String(m) : "");

/** Produto do item: o vínculo salvo na tela, senão o SKU da variação/anúncio = código, código de barras ou código da variação. */
export async function produtoDoItemShopee(i: ItemPedidoShopee): Promise<string | null> {
  const chave = { canal_anuncioId_variacaoId: { canal: CANAL_SHOPEE, anuncioId: String(i.item_id), variacaoId: variacaoShopee(i.model_id) } };
  const salvo = await prisma.anuncioMarketplace.findUnique({ where: chave });
  if (salvo?.produtoId) return salvo.produtoId;
  const sku = skuDoItem(i);
  const produtoId = sku ? await produtoPorSku(sku) : null;
  const titulo = `${i.item_name}${i.model_name ? ` · ${i.model_name}` : ""}`;
  await prisma.anuncioMarketplace.upsert({
    where: chave,
    create: { canal: CANAL_SHOPEE, anuncioId: String(i.item_id), variacaoId: variacaoShopee(i.model_id), titulo, sku, produtoId },
    update: { titulo, sku, ...(produtoId ? { produtoId } : {}) },
  });
  return produtoId;
}

// ---------- cliente (comprador)

/** Cliente da venda: pelo CPF/CNPJ, senão o mesmo comprador (usuário) de um pedido anterior, senão um cadastro novo. */
async function clienteDoComprador(p: PedidoShopee) {
  const doc = so(p.buyer_cpf_id);
  const documento = doc.length === 11 || doc.length === 14 ? doc : null;
  const usuario = p.buyer_username?.trim() || null;
  if (documento) {
    const x = await prisma.pessoa.findUnique({ where: { documento }, select: { id: true } });
    if (x) return x.id;
  }
  if (usuario) {
    const anterior = await prisma.pedidoMarketplace.findFirst({ where: { canal: CANAL_SHOPEE, compradorApelido: usuario, vendaId: { not: null } }, orderBy: { dataPedido: "desc" }, select: { vendaId: true } });
    const v = anterior?.vendaId ? await prisma.venda.findUnique({ where: { id: anterior.vendaId }, select: { clienteId: true } }) : null;
    if (v?.clienteId) return v.clienteId;
  }
  const nome = p.recipient_address?.name?.trim() || usuario || `Comprador Shopee ${p.buyer_user_id ?? ""}`.trim();
  return prisma.$transaction(async (tx) => {
    const [s] = await tx.$queryRaw<{ valor: number }[]>`INSERT INTO "Sequencia" (chave, valor) VALUES ('CLIENTE', 1) ON CONFLICT (chave) DO UPDATE SET valor = "Sequencia".valor + 1 RETURNING valor`;
    let codigo = s.valor;
    while (await tx.pessoa.findUnique({ where: { codigoCliente: codigo }, select: { id: true } })) codigo++;
    const x = await tx.pessoa.create({
      data: { nome, documento, tipoPessoa: documento?.length === 14 ? "JURIDICA" : "FISICA", cliente: true, codigoCliente: codigo, observacoes: `Comprador da Shopee${usuario ? ` (usuário ${usuario})` : ""}` },
      select: { id: true },
    });
    return x.id;
  });
}

// ---------- financeiro padrão (na empresa da Shopee)

async function padroesFinanceiros(r: IntegracaoMarketplace) {
  return prisma.$transaction(async (tx) => {
    await garantirPadroes(tx);
    const conta = r.contaBancariaId ? await tx.contaBancaria.findUnique({ where: { id: r.contaBancariaId } }) : null;
    const forma = r.formaPagamentoId ? await tx.formaPagamento.findUnique({ where: { id: r.formaPagamentoId } }) : null;
    const tarifa = await tx.categoriaFinanceira.upsert({ where: { empresaId_nome_tipo: { empresaId: LOJA_ATUAL, nome: "Tarifas de marketplace", tipo: "PAGAR" } },
      create: { nome: "Tarifas de marketplace", tipo: "PAGAR", grupoDre: "DESPESA_OPERACIONAL", codigo: "2.13" }, update: {},
    });
    await tx.canalVenda.upsert({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: r.canalVenda } }, create: { nome: r.canalVenda, ordem: 51 }, update: {} });
    return {
      contaId: (conta ?? (await tx.contaBancaria.upsert({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: "Shopee" } }, create: { nome: "Shopee" }, update: {} }))).id,
      formaId: (forma ?? (await tx.formaPagamento.upsert({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: "Shopee" } }, create: { nome: "Shopee", tPag: "99", diasPrazo: 0 }, update: {} }))).id,
      tarifaId: tarifa.id,
    };
  });
}

// ---------- histórico da venda

export const USUARIO_SHOPEE = { id: "", nome: "Shopee" };

/** Linha no histórico da venda, assinada pela "Shopee" (a tela mostra o selo nessas linhas). Não repete a mesma frase. */
export async function historicoShopee(vendaId: string, descricao: string, situacao?: string | null) {
  const ja = await prisma.vendaHistorico.findFirst({ where: { vendaId, descricao, usuarioNome: USUARIO_SHOPEE.nome }, select: { id: true } });
  if (!ja) await prisma.vendaHistorico.create({ data: { vendaId, descricao, usuarioNome: USUARIO_SHOPEE.nome, situacao: situacao ?? null } });
}

const MARCAS_HISTORICO: Record<string, string> = {
  SHIPPED: "enviado (em transporte)", TO_CONFIRM_RECEIVE: "entregue, aguardando o comprador confirmar", COMPLETED: "concluído (comprador recebeu)",
  TO_RETURN: "com pedido de devolução (veja em Atendimento da Shopee)", INVOICE_PENDING: "aguardando a nota fiscal na Shopee (emita e informe a NF-e na Central do Vendedor)",
};

// ---------- processamento de um pedido

type Resultado = { etapa: EtapaPedido; vendaCriada?: boolean; baixado?: boolean; cancelado?: boolean };

const valorItens = (p: PedidoShopee) => arred(p.item_list.reduce((s, i) => s + Number(i.model_discounted_price ?? i.model_original_price ?? 0) * Number(i.model_quantity_purchased), 0));
const infoRepasse = (j: unknown): InfoRepasse => (j && !Array.isArray(j) && typeof j === "object" ? (j as InfoRepasse) : {});

/**
 * Leva um pedido da Shopee até onde ele pode ir: registra, gera a venda, baixa o repasse ou cancela.
 * Idempotente: rodar de novo com o mesmo pedido não duplica venda, baixa nem tarifa.
 */
export async function processarPedidoShopee(sh: ClienteShopee, pedido: PedidoShopee, deps: DepsShopee = {}): Promise<Resultado> {
  const r = (await integracaoShopee())!;
  return naLoja(r.empresaId, () => processar(sh, pedido, r, deps));
}

async function processar(sh: ClienteShopee, pedido: PedidoShopee, r: IntegracaoMarketplace, deps: DepsShopee): Promise<Resultado> {
  const agora = deps.agora ?? new Date();
  const externoId = pedido.order_sn;
  const chave = { canal_externoId: { canal: CANAL_SHOPEE, externoId } };
  const criado = deSeg(pedido.create_time) ?? agora;
  const pago = deSeg(pedido.pay_time);
  const dataPedido = pago ?? criado;
  const total = valorItens(pedido);
  const base = {
    situacaoExterna: pedido.order_status, dataPedido, compradorApelido: pedido.buyer_username ?? null, total: D(total),
    bruto: pedido.total_amount != null ? D(Number(pedido.total_amount)) : null, dados: pedido as unknown as Prisma.InputJsonValue,
  };
  const atual = await prisma.pedidoMarketplace.upsert({
    where: chave,
    create: { canal: CANAL_SHOPEE, externoId, etapa: "AGUARDANDO_PAGAMENTO", ...base, compradorNome: pedido.recipient_address?.name ?? null },
    update: base,
  });
  const marcar = (etapa: EtapaPedido, extra: Prisma.PedidoMarketplaceUpdateInput = {}) =>
    prisma.pedidoMarketplace.update({ where: { id: atual.id }, data: { etapa, erro: null, ...extra } }).then(() => etapa);
  const cancelado = pedido.order_status === "CANCELLED";

  if (atual.etapa === "LIBERADO" && !cancelado) return { etapa: "LIBERADO" };
  if (!atual.vendaId && r.importarDesde && criado < r.importarDesde) return { etapa: await marcar("IGNORADO") };

  if (cancelado) {
    if (atual.etapa === "LIBERADO") {
      await prisma.pedidoMarketplace.update({ where: { id: atual.id }, data: { erro: "Cancelado na Shopee depois do repasse: confira o estorno na carteira da Shopee e faça a devolução da venda" } });
      return { etapa: "LIBERADO" };
    }
    if (atual.vendaId && r.cancelarAuto) {
      const cancel = await situacaoCancelada();
      const venda = await prisma.venda.findUnique({ where: { id: atual.vendaId }, select: { situacaoId: true, numero: true } });
      if (cancel && venda && venda.situacaoId !== cancel.id) {
        try {
          await alterarSituacaoPedido(atual.vendaId, cancel.id, USUARIO_SHOPEE, { observacao: `Pedido ${externoId} cancelado na Shopee${pedido.cancel_reason ? ` (${pedido.cancel_reason})` : ""}` });
        } catch (e) {
          await prisma.pedidoMarketplace.update({ where: { id: atual.id }, data: { etapa: "ERRO", erro: `Cancelado na Shopee, mas a venda nº ${venda.numero} não foi cancelada: ${e instanceof Error ? e.message : String(e)}` } });
          return { etapa: "ERRO" };
        }
        return { etapa: await marcar("CANCELADO"), cancelado: true };
      }
    }
    return { etapa: await marcar("CANCELADO", atual.vendaId && !r.cancelarAuto ? { erro: "Cancelado na Shopee: cancele a venda no MXERP" } : {}) };
  }
  if (pedido.order_status === "UNPAID") return { etapa: await marcar("AGUARDANDO_PAGAMENTO") };

  const previsao = new Date(dataPedido.getTime() + r.diasLiberacao * 86400_000);
  let vendaCriada = false;
  if (!atual.vendaId) {
    const produtos: string[] = [];
    const faltam: string[] = [];
    for (const i of pedido.item_list) {
      const p = await produtoDoItemShopee(i);
      if (p) produtos.push(p); else faltam.push(`${i.item_name}${i.model_name ? ` (${i.model_name})` : ""}${skuDoItem(i) ? ` (SKU ${skuDoItem(i)})` : " (sem SKU)"}`);
    }
    if (faltam.length) return { etapa: await marcar("SEM_VINCULO", { erro: `Ligue ao produto: ${faltam.join("; ")}` }) };
    // pega o pedido antes, para dois processos (agendador e notificação) não gerarem duas vendas
    const pega = await prisma.pedidoMarketplace.updateMany({ where: { id: atual.id, vendaId: null, etapa: { not: "GERANDO" } }, data: { etapa: "GERANDO" } });
    if (!pega.count) return { etapa: "GERANDO" };
    try {
      const clienteId = await clienteDoComprador(pedido);
      const fin = await padroesFinanceiros(r);
      const situacao = await situacaoDaVenda(r);
      const cadastro = await prisma.produto.findMany({ where: { id: { in: produtos } }, select: { id: true, nome: true, codigo: true, unidade: true } });
      const porId = new Map(cadastro.map((p) => [p.id, p]));
      const linhas: LinhaProduto[] = pedido.item_list.map((i, k) => {
        const p = porId.get(produtos[k])!;
        return {
          produtoId: p.id, nome: p.nome, codigo: p.codigo, unidade: p.unidade, detalhes: `${i.item_name}${i.model_name ? ` · ${i.model_name}` : ""} (${i.item_id})`,
          quantidade: String(i.model_quantity_purchased), tipoValorId: "", valorUnit: Number(i.model_discounted_price ?? i.model_original_price ?? 0).toFixed(2), desconto: "", descontoPct: false,
        };
      });
      const dia = iso(diaSP(dataPedido));
      const vencimento = iso(diaSP(previsao));
      const dados: DadosOrcamento = {
        tipo: "PRODUTO", numero: "", clienteId, clienteNome: "", data: dia, validade: "", vendedorId: "", prazoEntrega: "", aosCuidados: "",
        canal: r.canalVenda, centroCusto: "", introducao: "", situacaoId: situacao.id, produtos: linhas, servicos: [],
        transportadoraId: "", transportadoraNome: "", frete: "0", mostrarEntrega: false, enderecoEntregaId: "",
        desconto: "", descontoPct: false, exibirTotal: true, gerarCondicoes: true, condicao: "AVISTA", formaPagamentoId: fin.formaId,
        vencimento, intervaloDias: "30", numParcelas: "1", primeiraParcela: vencimento, parcelas: [],
        observacoes: `Pedido Shopee nº ${externoId}${pedido.buyer_username ? ` · comprador ${pedido.buyer_username}` : ""}${pedido.message_to_seller ? `\nRecado do comprador: ${pedido.message_to_seller}` : ""}`,
        observacaoInterna: "", camposExtras: {},
      };
      const v = await salvarPedido(dados, USUARIO_SHOPEE, undefined, { permitirNegativo: true });
      const det = await detalheRepasse(sh, externoId);
      const info: InfoRepasse = { ...infoRepasse(atual.pagamentos), detalhe: det };
      await prisma.pedidoMarketplace.update({
        where: { id: atual.id },
        data: {
          vendaId: v.id, etapa: "AGUARDANDO_LIBERACAO", erro: null, compradorNome: pedido.recipient_address?.name ?? atual.compradorNome, compradorDocumento: so(pedido.buyer_cpf_id) || null,
          liberacaoPrevista: previsao, ...(det?.escrow_amount != null ? { liquido: D(Number(det.escrow_amount)) } : {}), pagamentos: info as unknown as Prisma.InputJsonValue,
        },
      });
      await historicoShopee(v.id, `Venda originada na Shopee: pedido nº ${externoId}${pedido.buyer_username ? `, comprador ${pedido.buyer_username}` : ""}. Itens ${brlTxt(total)}${det?.escrow_amount != null ? `; repasse previsto ${brlTxt(Number(det.escrow_amount))}` : ""}; previsão do repasse ${diaTxt(previsao)}`);
      vendaCriada = true;
    } catch (e) {
      await prisma.pedidoMarketplace.update({ where: { id: atual.id }, data: { etapa: "ERRO", erro: `Venda não gerada: ${e instanceof Error ? e.message : String(e)}` } });
      return { etapa: "ERRO" };
    }
  }
  const p = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { id: atual.id } });
  if (p.vendaId && MARCAS_HISTORICO[pedido.order_status]) await historicoShopee(p.vendaId, `Shopee: pedido ${externoId} ${MARCAS_HISTORICO[pedido.order_status]}`);
  const info = infoRepasse(p.pagamentos);
  if (info.liberado && info.repasse != null) {
    const baixa = await baixarRepasse(externoId, info, r);
    return { etapa: baixa.etapa, vendaCriada, baixado: baixa.baixado };
  }
  const etapa = await marcar("AGUARDANDO_LIBERACAO");
  return { etapa, vendaCriada };
}

/** Repasse visto no extrato: guarda no pedido e, se já há venda, baixa. */
export async function registrarRepasse(sh: ClienteShopee, x: RepasseShopee) {
  const r = (await integracaoShopee())!;
  return naLoja(r.empresaId, async () => {
    const p = await prisma.pedidoMarketplace.findUnique({ where: { canal_externoId: { canal: CANAL_SHOPEE, externoId: x.order_sn } } });
    if (!p || p.etapa === "LIBERADO") return { etapa: (p?.etapa ?? "IGNORADO") as EtapaPedido, baixado: false };
    const antes = infoRepasse(p.pagamentos);
    const info: InfoRepasse = {
      ...antes, liberado: true, repasse: arred(Number(x.payout_amount)), liberadoEm: deSeg(x.escrow_release_time)?.toISOString() ?? null,
      detalhe: antes.detalhe ?? (await detalheRepasse(sh, x.order_sn)),
    };
    await prisma.pedidoMarketplace.update({ where: { id: p.id }, data: { pagamentos: info as unknown as Prisma.InputJsonValue, liquido: D(info.repasse!), liberacaoPrevista: deSeg(x.escrow_release_time) } });
    if (!p.vendaId || p.etapa === "IGNORADO" || p.etapa === "CANCELADO") return { etapa: p.etapa as EtapaPedido, baixado: false };
    return baixarRepasse(x.order_sn, info, r);
  });
}

/** Baixa a conta a receber da venda na conta da Shopee e lança a tarifa (diferença para o repasse) como paga. */
async function baixarRepasse(externoId: string, info: InfoRepasse, r: IntegracaoMarketplace): Promise<{ etapa: EtapaPedido; baixado: boolean }> {
  const fin = await padroesFinanceiros(r);
  const quando = diaSP(info.liberadoEm ? new Date(info.liberadoEm) : new Date());
  const liquido = Number(info.repasse ?? 0);
  return prisma.$transaction(async (tx) => {
    const [trava] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "PedidoMarketplace" WHERE canal = ${CANAL_SHOPEE} AND "externoId" = ${externoId} FOR UPDATE`;
    const p = await tx.pedidoMarketplace.findUniqueOrThrow({ where: { id: trava.id } });
    if (p.etapa === "LIBERADO" || !p.vendaId) return { etapa: p.etapa as EtapaPedido, baixado: false };
    const contas = await tx.lancamento.findMany({ where: { origemTipo: "VENDA", origemId: p.vendaId, tipo: "RECEBER" }, orderBy: { parcela: "asc" } });
    const venda = await tx.venda.findUniqueOrThrow({ where: { id: p.vendaId }, select: { numero: true, empresaId: true } });
    if (!contas.length) {
      await tx.pedidoMarketplace.update({ where: { id: p.id }, data: { etapa: "ERRO", erro: `Repasse liberado, mas a venda nº ${venda.numero} não tem conta a receber (a situação dela não lança o financeiro?)` } });
      return { etapa: "ERRO" as EtapaPedido, baixado: false };
    }
    const pendentes = contas.filter((l) => !l.pagoEm);
    const recebido = contas.reduce((s, l) => s + Number(l.valor), 0);
    const tarifa = arred(recebido - liquido);
    if (pendentes.length < contas.length) {
      await tx.pedidoMarketplace.update({ where: { id: p.id }, data: { etapa: "LIBERADO", liberadoEm: quando, tarifa: D(Math.max(0, tarifa)), erro: "A conta a receber já tinha sido baixada à mão: a tarifa não foi lançada" } });
      return { etapa: "LIBERADO" as EtapaPedido, baixado: false };
    }
    // repasse maior que o valor dos itens (frete pago pelo comprador que fica com o vendedor, incentivo): a sobra entra como acréscimo
    const sobra = tarifa < 0 ? -tarifa : 0;
    for (const [k, l] of pendentes.entries()) {
      const juros = k === 0 ? sobra : 0;
      await tx.lancamento.update({ where: { id: l.id }, data: { pagoEm: quando, contaBancariaId: fin.contaId, juros: D(juros), desconto: D(0), valorPago: D(Number(l.valor) + juros), observacao: [l.observacao, `Repasse da Shopee (pedido ${externoId})`].filter(Boolean).join("\n") } });
    }
    let lancamentoTarifaId: string | null = null;
    if (tarifa > 0.009) {
      const det = info.detalhe;
      const partes = det ? [
        det.commission_fee ? `comissão ${brlTxt(Number(det.commission_fee))}` : "", det.service_fee ? `taxa de serviço ${brlTxt(Number(det.service_fee))}` : "",
        det.seller_transaction_fee ? `taxa de transação ${brlTxt(Number(det.seller_transaction_fee))}` : "", det.voucher_from_seller ? `cupom da loja ${brlTxt(Number(det.voucher_from_seller))}` : "",
      ].filter(Boolean) : [];
      const t = await tx.lancamento.create({
        data: {
          tipo: "PAGAR", descricao: `Tarifas Shopee · pedido ${externoId} (venda nº ${venda.numero})`, categoriaId: fin.tarifaId, contaBancariaId: fin.contaId,
          formaPagamentoId: fin.formaId, valor: D(tarifa), vencimento: quando, competencia: quando, pagoEm: quando, valorPago: D(tarifa), empresaId: venda.empresaId,
          observacao: `Descontado no repasse da Shopee${partes.length ? `: ${partes.join(", ")}` : " (comissão, taxas, cupons e frete)"}`,
        },
      });
      lancamentoTarifaId = t.id;
    }
    await tx.pedidoMarketplace.update({ where: { id: p.id }, data: { etapa: "LIBERADO", liberadoEm: quando, liquido: D(liquido), tarifa: D(Math.max(0, tarifa)), lancamentoTarifaId, erro: null } });
    await tx.vendaHistorico.create({ data: { vendaId: p.vendaId, usuarioNome: USUARIO_SHOPEE.nome, descricao: `Shopee repassou o pedido ${externoId}: recebido ${brlTxt(liquido)} na conta, tarifas ${brlTxt(Math.max(0, tarifa))}` } });
    return { etapa: "LIBERADO" as EtapaPedido, baixado: true };
  });
}

// ---------- sincronização

export type ResumoSincShopee = { pedidos: number; vendas: number; baixas: number; cancelados: number; semVinculo: number; erros: string[] };

/**
 * Busca os pedidos alterados desde a última vez (com 2 dias de folga), o extrato de repasses do mesmo período e
 * reconfere os pedidos com erro ou sem vínculo. Sem conexão, desligada ou com a busca automática desligada (quando
 * `auto`), não faz nada.
 */
export async function sincronizarShopee(deps: DepsShopee & { auto?: boolean } = {}): Promise<ResumoSincShopee | { ignorado: string }> {
  const r = await integracaoShopee();
  if (!r?.refreshTokenCifrado) return { ignorado: "Shopee não conectada" };
  if (!r.ativo) return { ignorado: "integração com a Shopee desligada" };
  if (deps.auto && !r.sincronizarAuto) return { ignorado: "busca automática desligada" };
  const agora = deps.agora ?? new Date();
  const res: ResumoSincShopee = { pedidos: 0, vendas: 0, baixas: 0, cancelados: 0, semVinculo: 0, erros: [] };
  const conta = (x: Resultado) => {
    res.pedidos++;
    if (x.vendaCriada) res.vendas++;
    if (x.baixado) res.baixas++;
    if (x.cancelado) res.cancelados++;
    if (x.etapa === "SEM_VINCULO") res.semVinculo++;
  };
  try {
    const sh = await ClienteShopee.criar(deps);
    // no máximo 90 dias para trás numa busca (a primeira, com "pedidos a partir de" antigo)
    const inicio = new Date(Math.max(r.importarDesde?.getTime() ?? agora.getTime() - 30 * 86400_000, (r.ultimaSincEm?.getTime() ?? 0) - 2 * 86400_000, agora.getTime() - 90 * 86400_000));
    const sns = await pedidosAlterados(sh, inicio, agora);
    // reconfere os que deram erro ou esperavam o vínculo
    const parados = await naLoja(r.empresaId, () => prisma.pedidoMarketplace.findMany({
      where: { canal: CANAL_SHOPEE, etapa: { in: ["ERRO", "SEM_VINCULO", "GERANDO"] }, updatedAt: { lte: new Date(agora.getTime() - 10 * 60_000) } }, take: 100, select: { id: true, externoId: true, etapa: true, vendaId: true },
    }));
    for (const p of parados) if (p.etapa === "GERANDO" && !p.vendaId) await prisma.pedidoMarketplace.update({ where: { id: p.id }, data: { etapa: "ERRO" } });
    const todos = [...new Set([...sns, ...parados.map((p) => p.externoId)])];
    for (const pedido of await pedidosShopee(sh, todos)) {
      try { conta(await processarPedidoShopee(sh, pedido, { ...deps, agora })); } catch (e) { res.erros.push(`Pedido ${pedido.order_sn}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    // repasses: desde o mais antigo que ainda espera (limitado a 90 dias) ou o início da busca
    const maisAntigo = await naLoja(r.empresaId, () => prisma.pedidoMarketplace.findFirst({ where: { canal: CANAL_SHOPEE, etapa: "AGUARDANDO_LIBERACAO" }, orderBy: { dataPedido: "asc" }, select: { dataPedido: true } }));
    const deRep = new Date(Math.max(agora.getTime() - 90 * 86400_000, Math.min(inicio.getTime(), maisAntigo?.dataPedido.getTime() ?? inicio.getTime())));
    for (const x of await repassesLiberados(sh, deRep, agora)) {
      try {
        const b = await registrarRepasse(sh, x);
        if (b.baixado) res.baixas++;
      } catch (e) { res.erros.push(`Repasse ${x.order_sn}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    const msg = `${res.pedidos} pedido(s) conferido(s): ${res.vendas} venda(s) nova(s), ${res.baixas} repasse(s) baixado(s), ${res.cancelados} cancelado(s)${res.semVinculo ? `, ${res.semVinculo} sem vínculo` : ""}${res.erros.length ? `, ${res.erros.length} erro(s): ${res.erros[0]}` : ""}`;
    await prisma.integracaoMarketplace.update({ where: { id: CANAL_SHOPEE }, data: { ultimaSincEm: agora, ultimaSincMsg: msg } });
    return res;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await prisma.integracaoMarketplace.update({ where: { id: CANAL_SHOPEE }, data: { ultimaSincMsg: `Erro: ${msg}` } });
    throw e;
  }
}

/**
 * Aviso (push) da Shopee: o endereço leva um token secreto. Pedido mudou (code 3) → reprocessa o pedido;
 * avaliação, chat ou devolução → atualiza o atendimento. O resto é ignorado.
 */
export async function receberNotificacaoShopee(token: string, corpo: { code?: number; shop_id?: number | string; data?: { ordersn?: string; order_sn?: string } }, deps: DepsShopee = {}) {
  const r = await integracaoShopee();
  if (!r?.webhookToken || Buffer.from(token).length !== Buffer.from(r.webhookToken).length || !timingSafeEqual(Buffer.from(token), Buffer.from(r.webhookToken))) return { status: 404 as const };
  if (!r.ativo || !r.refreshTokenCifrado) return { status: 200 as const, ignorado: "integração desligada" };
  if (r.contaId && corpo.shop_id != null && String(corpo.shop_id) !== r.contaId) return { status: 200 as const, ignorado: "outra loja" };
  const sn = corpo.data?.ordersn ?? corpo.data?.order_sn;
  if (corpo.code === 3 && sn) {
    const sh = await ClienteShopee.criar(deps);
    const [pedido] = await pedidosShopee(sh, [sn]);
    if (!pedido) return { status: 200 as const, ignorado: "pedido não encontrado" };
    const x = await processarPedidoShopee(sh, pedido, deps);
    return { status: 200 as const, etapa: x.etapa };
  }
  if (corpo.code === 10 || corpo.code === 29 || corpo.code === 7) {
    const { sincronizarAtendimentoShopee } = await import("./atendimentoShopee");
    await sincronizarAtendimentoShopee(deps);
    return { status: 200 as const, atendimento: true };
  }
  return { status: 200 as const, ignorado: `código ${corpo.code ?? "?"}` };
}

/** Liga um anúncio a um produto (pelo código) e reprocessa os pedidos que esperavam por ele. */
export async function vincularAnuncioShopee(anuncioIdInterno: string, codigoProduto: string, deps: DepsShopee = {}) {
  const a = await prisma.anuncioMarketplace.findUniqueOrThrow({ where: { id: anuncioIdInterno } });
  if (a.canal !== CANAL_SHOPEE) throw new ShopeeError("Este anúncio não é da Shopee");
  const codigo = codigoProduto.trim();
  let produtoId: string | null = null;
  if (codigo) {
    const p = (await prisma.produto.findUnique({ where: { codigo }, select: { id: true } })) ?? (await prisma.produto.findFirst({ where: { gtin: codigo }, select: { id: true } }));
    if (!p) throw new ShopeeError(`Não há produto com o código ${codigo}`);
    produtoId = p.id;
  }
  await prisma.anuncioMarketplace.update({ where: { id: a.id }, data: { produtoId } });
  if (!produtoId) return { reprocessados: 0 };
  const r = await integracaoShopee();
  const esperando = await naLoja(r?.empresaId ?? null, () => prisma.pedidoMarketplace.findMany({ where: { canal: CANAL_SHOPEE, etapa: "SEM_VINCULO" } }));
  const doAnuncio = esperando.filter((p) => ((p.dados as unknown as PedidoShopee).item_list ?? []).some((i) => String(i.item_id) === a.anuncioId && variacaoShopee(i.model_id) === a.variacaoId));
  if (!doAnuncio.length) return { reprocessados: 0 };
  const sh = await ClienteShopee.criar(deps);
  let n = 0;
  for (const pedido of await pedidosShopee(sh, doAnuncio.map((p) => p.externoId))) { await processarPedidoShopee(sh, pedido, deps); n++; }
  return { reprocessados: n };
}

/** Pedido com erro: consulta de novo e processa. */
export async function reprocessarPedidoShopee(id: string, deps: DepsShopee = {}) {
  const p = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { id } });
  if (p.etapa === "GERANDO" && !p.vendaId) await prisma.pedidoMarketplace.update({ where: { id: p.id }, data: { etapa: "ERRO" } });
  const sh = await ClienteShopee.criar(deps);
  const [pedido] = await pedidosShopee(sh, [p.externoId]);
  if (!pedido) throw new ShopeeError(`A Shopee não encontrou o pedido ${p.externoId}`);
  return processarPedidoShopee(sh, pedido, deps);
}
