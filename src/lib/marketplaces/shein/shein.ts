import { createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { IntegracaoMarketplace } from "@prisma/client";
import { decifrar } from "@/lib/seguranca/segredos";
import type { RespostaHttp, TransporteHttp } from "../mercadolivre";
import {
  MarketplaceError, json, type AdaptadorMarketplace, type AnuncioNorm, type AtributoNorm, type CategoriaNorm, type Conexao, type DevolucaoNorm, type ItemNorm,
  type PedidoNorm, type RepasseNorm, type Tokens,
} from "../motor/adaptador";
import { enderecoPublico, linkFoto } from "../motor/fotos";

/**
 * Shein (SHEIN Open Platform, loja de autogestão no Brasil) para o motor dos marketplaces.
 *
 *  - Autorização: a pessoa abre o link de autorização da Shein (appid + endereço de volta em base64 + state), entra
 *    com a conta do Seller Hub e volta com ?tempToken=… (vale 10 minutos). O tempToken vira o par openKeyId +
 *    secretKey (que não vence) em /open-api/auth/get-by-token; o secretKey vem cifrado (AES-128-CBC, chave = App
 *    Secret, IV fixo "space-station-de"). O par fica guardado cifrado como se fosse o token.
 *  - Assinatura de toda chamada: cabeçalhos x-lt-openKeyId, x-lt-timestamp (ms) e x-lt-signature =
 *    aleatório (5) + base64(hex(HMAC-SHA256(secretKey + aleatório, "openKeyId&timestamp&caminho"))).
 *    No get-by-token vai x-lt-appid e a chave é o App Secret.
 *  - Datas das consultas de lista vão no horário de Pequim (UTC+8), "AAAA-MM-DD HH:mm:ss", janelas de 48 horas.
 *  - Pedido: cada unidade é uma linha (goodsId); agrupamos por SKU. A Shein não informa o comprador.
 *  - Repasse: "contas de conferência" (check orders) por pedido; quando todas estão pagas (status 3), a conta é baixada
 *    na data do pagamento.
 *  - Anúncio = SKU da Shein (anuncioId = skuCode, variacaoId = SKC, que é o que se pausa). Preço por site (shein-br),
 *    estoque virtual do armazém do vendedor (OVERWRITE).
 *  - Publicar: categoria (busca pelo nome na árvore da loja), variação principal da SKC (ex.: cor) e atributos
 *    obrigatórios; fotos convertidas pela Shein a partir do link assinado do ERP.
 */

export const HOST_SHEIN = "https://openapi.sheincorp.com";
export const AUTORIZAR_SHEIN = "https://openapi-sem.sheincorp.com/#/empower";
const IV_SHEIN = "space-station-de";
const IDIOMA = "pt-BR";

const n = (v: unknown) => { const x = Number(v ?? 0); return Number.isFinite(x) ? x : 0; };
const arred = (v: number) => Math.round(v * 100) / 100;
const espera = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** "AAAA-MM-DD HH:mm:ss" no horário de Pequim */
export const horaPequim = (d: Date) => new Date(d.getTime() + 8 * 3600_000).toISOString().slice(0, 19).replace("T", " ");
/** Data da Shein: "AAAA-MM-DD HH:mm:ss" (Pequim) ou ISO com fuso ("…+0800"). */
export function dataShein(s: string | null | undefined): Date | null {
  if (!s) return null;
  const t = s.trim();
  const d = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(t) ? new Date(`${t.replace(" ", "T")}+08:00`) : new Date(t.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isNaN(d.getTime()) ? null : d;
}

// ---------- assinatura e chaves

export function assinarShein(chave: string, id: string, timestamp: string, caminho: string, aleatorio = randomBytes(8).toString("hex").slice(0, 5)) {
  const hex = createHmac("sha256", `${chave}${aleatorio}`).update(`${id}&${timestamp}&${caminho}`).digest("hex");
  return `${aleatorio}${Buffer.from(hex).toString("base64")}`;
}

/** secretKey devolvido pelo get-by-token: base64 → AES-128-CBC com o App Secret (16 primeiros bytes) e IV fixo. */
export function decifrarSegredoShein(cifrado: string, appSecret: string) {
  const chave = Buffer.alloc(16);
  Buffer.from(appSecret, "utf8").copy(chave, 0, 0, 16);
  const d = createDecipheriv("aes-128-cbc", chave, Buffer.from(IV_SHEIN, "utf8"));
  return Buffer.concat([d.update(Buffer.from(cifrado, "base64")), d.final()]).toString("utf8");
}

const parChaves = (access: string) => {
  const [id, seg] = access.split("\n");
  if (!id || !seg) throw new MarketplaceError("Chaves da Shein inválidas: clique em Conectar de novo");
  return { id, seg };
};

// ---------- chamadas

type RespostaShein<T> = { code?: string | number; msg?: string; info?: T; traceId?: string };

async function chamar(c: Conexao, caminho: string, corpo: unknown = {}, metodo: "POST" | "GET" = "POST", query: Record<string, string> = {}): Promise<RespostaHttp> {
  const { id, seg } = parChaves(await c.token());
  const q = new URLSearchParams(query);
  const url = `${c.extras.host || HOST_SHEIN}${caminho}${q.size ? `?${q}` : ""}`;
  const ir = () => {
    const ts = String(Date.now());
    return c.transporte(metodo, url, {
      "Content-Type": "application/json;charset=UTF-8", Accept: "application/json", language: IDIOMA,
      "x-lt-openKeyId": id, "x-lt-timestamp": ts, "x-lt-signature": assinarShein(seg, id, ts, caminho),
    }, metodo === "GET" ? null : JSON.stringify(corpo));
  };
  let resp = await ir();
  for (let i = 0; resp.status === 429 && i < 3; i++) { await espera(2000 * (i + 1)); resp = await ir(); }
  return resp;
}

async function ok<T>(c: Conexao, caminho: string, corpo: unknown = {}, metodo: "POST" | "GET" = "POST", query: Record<string, string> = {}): Promise<T> {
  const resp = await chamar(c, caminho, corpo, metodo, query);
  const j = json<RespostaShein<T>>(resp);
  if (resp.status === 429) throw new MarketplaceError(`Shein: limite de chamadas atingido (${caminho}). Tente de novo em alguns minutos`);
  if (resp.status < 200 || resp.status >= 300 || !j || String(j.code) !== "0") {
    throw new MarketplaceError(`Shein: ${caminho} (HTTP ${resp.status}${j?.code != null ? `, código ${j.code}` : ""}): ${j?.msg ?? resp.corpo.slice(0, 300)}`);
  }
  return (j.info ?? ({} as T));
}

// ---------- tokens

async function trocarToken(r: IntegracaoMarketplace, tempToken: string, transporte: TransporteHttp): Promise<Tokens> {
  const caminho = "/open-api/auth/get-by-token";
  const appSecret = decifrar(r.clientSecretCifrado);
  const ts = String(Date.now());
  const resp = await transporte("POST", `${HOST_SHEIN}${caminho}`, {
    "Content-Type": "application/json;charset=UTF-8", Accept: "application/json", language: IDIOMA,
    "x-lt-appid": r.clientId, "x-lt-timestamp": ts, "x-lt-signature": assinarShein(appSecret, r.clientId, ts, caminho),
  }, JSON.stringify({ tempToken }));
  const j = json<RespostaShein<{ openKeyId?: string; secretKey?: string; supplierId?: number }>>(resp);
  if (resp.status !== 200 || String(j?.code) !== "0" || !j?.info?.openKeyId || !j.info.secretKey) {
    throw new MarketplaceError(`a Shein recusou a autorização (HTTP ${resp.status}): ${j?.msg ?? resp.corpo.slice(0, 200)}. O tempToken vale 10 minutos: clique em Conectar de novo`);
  }
  let segredo: string;
  try { segredo = decifrarSegredoShein(j.info.secretKey, appSecret); } catch { throw new MarketplaceError("Não foi possível abrir a chave da Shein: confira o App Secret Key e conecte de novo"); }
  const par = `${j.info.openKeyId}\n${segredo}`;
  // o par não vence: guardamos como token de longa duração (e como "refresh", para a renovação devolver o mesmo)
  return { access: par, refresh: par, expiraEm: new Date(Date.now() + 3650 * 86400_000) };
}

// ---------- pedidos

type ItemShein = {
  goodsId?: number; skuCode?: string; skc?: string; sellerSku?: string; goodsTitle?: string; newGoodsStatus?: number; goodsExchangeTag?: number;
  skuAttribute?: { attrName?: string; language?: string }[]; sellerCurrencyPrice?: number; sellerCurrencyDiscountPrice?: number | null;
  orderCurrencyStoreCouponPrice?: number; orderCurrencyPromotionPrice?: number;
};
export type PedidoShein = {
  orderNo: string; orderStatus?: number | string; orderTime?: string; paymentTime?: string; orderAllocateTime?: string; orderMsgUpdateTime?: string;
  orderGoodsInfoList?: ItemShein[]; productTotalPrice?: number; storeDiscountTotalPrice?: number; promotionDiscountTotalPrice?: number;
  estimatedGrossIncome?: number; totalCommission?: number; salesSite?: string;
};

const CANCELADO = new Set([6, 9]);
const MARCAS: Record<number, string> = { 4: "enviado", 5: "entregue", 8: "extraviado (perda registrada na Shein)" };
const ROTULO_STATUS: Record<number, string> = { 1: "pendente", 2: "a enviar", 3: "aguardando envio da Shein", 4: "enviado", 5: "entregue", 6: "reembolsado", 7: "aguardando coleta", 8: "perda registrada", 9: "recusado na entrega" };

/** Pedido da Shein → pedido do motor. Item = preço com desconto do vendedor (cupom da loja e promoção). */
export function traduzirPedidoShein(o: PedidoShein): PedidoNorm {
  const st = n(o.orderStatus);
  const itens: ItemNorm[] = [];
  // linha "trocada" (2 = item substituído, 4 = troca desfeita) não conta
  for (const g of (o.orderGoodsInfoList ?? []).filter((x) => !x.goodsExchangeTag || x.goodsExchangeTag === 1 || x.goodsExchangeTag === 3)) {
    const preco = g.sellerCurrencyDiscountPrice != null && n(g.sellerCurrencyDiscountPrice) > 0
      ? n(g.sellerCurrencyDiscountPrice) : n(g.sellerCurrencyPrice) - n(g.orderCurrencyStoreCouponPrice) - n(g.orderCurrencyPromotionPrice);
    const anuncioId = g.skuCode ?? g.sellerSku ?? "?";
    const igual = itens.find((x) => x.anuncioId === anuncioId);
    if (igual) { igual.precoUnit = arred((igual.precoUnit * igual.quantidade + preco) / (igual.quantidade + 1)); igual.quantidade++; continue; }
    const variacao = (g.skuAttribute ?? []).filter((a) => !a.language || /^pt/i.test(a.language)).map((a) => a.attrName).filter(Boolean).join(" / ") || null;
    itens.push({ anuncioId, variacaoId: g.skc ?? "", titulo: g.goodsTitle ?? "Produto", variacao, sku: g.sellerSku?.trim() || null, quantidade: 1, precoUnit: arred(preco) });
  }
  const cancelado = CANCELADO.has(st);
  return {
    externoId: o.orderNo, situacao: cancelado ? "CANCELADO" : "PAGO", situacaoExterna: ROTULO_STATUS[st] ?? String(o.orderStatus ?? ""),
    criadoEm: dataShein(o.orderTime ?? o.orderAllocateTime) ?? new Date(), pagoEm: cancelado ? null : dataShein(o.paymentTime ?? o.orderAllocateTime ?? o.orderTime),
    // a Shein não informa o comprador: todas as vendas vão para um cliente só, "Comprador Shein"
    comprador: { id: null, apelido: "Comprador Shein", nome: "Comprador Shein", documento: null },
    itens, totalPago: arred(itens.reduce((t, i) => t + i.precoUnit * i.quantidade, 0)), recado: st === 8 ? "Perda registrada na Shein" : null,
    motivoCancelamento: cancelado ? (st === 9 ? "recusado pelo comprador na entrega" : "reembolsado ao comprador na Shein") : null, marcaHistorico: MARCAS[st] ?? null, dados: o,
  };
}

// ---------- repasse (contas de conferência)

export type ConferenciaShein = {
  bzOrderNo: string; checkOrderNo?: string; checkStatus?: number; completedPayTime?: string | null; estimateIncomeMoneyTotal?: number; incomeExpenditureType?: number; secondOrderType?: number;
};

/** Contas de conferência de um pedido → repasse (só quando todas foram pagas). */
export function repasseShein(pedido: string, l: ConferenciaShein[]): RepasseNorm | null {
  if (!l.length || l.some((x) => n(x.checkStatus) !== 3)) return null;
  let liquido = 0, quando = 0;
  for (const x of l) {
    liquido += Math.abs(n(x.estimateIncomeMoneyTotal)) * (n(x.incomeExpenditureType) === 2 ? -1 : 1);
    quando = Math.max(quando, dataShein(x.completedPayTime)?.getTime() ?? 0);
  }
  return { externoId: pedido, liquido: arred(liquido), liberadoEm: new Date(quando || Date.now()), detalhe: [] };
}

// ---------- anúncios

type ProdutoLista = { spuName: string; skcName: string; skuCodeList?: string[] };
type Multi = { language?: string; productName?: string };
type SpuShein = {
  categoryId?: number; productMultiNameList?: Multi[];
  skcInfoList?: {
    skcName: string; productMultiNameList?: Multi[]; shelfStatusInfoList?: { shelfStatus?: number; siteAbbr?: string }[]; skcImageInfoList?: { imageUrl?: string }[];
    skuInfoList?: { skuCode: string; supplierSku?: string; priceInfoList?: { basePrice?: number; specialPrice?: number | null; site?: string }[] }[];
  }[];
};

const nomePt = (l?: Multi[]) => (l ?? []).find((x) => /^pt/i.test(x.language ?? ""))?.productName ?? l?.[0]?.productName ?? null;

/** Lista de produtos publicados: página a página (pageNum/pageSize). */
async function produtos(c: Conexao): Promise<ProdutoLista[]> {
  const out: ProdutoLista[] = [];
  for (let pagina = 1; pagina <= 200; pagina++) {
    const i = await ok<{ data?: ProdutoLista[] }>(c, "/open-api/openapi-business-backend/product/query", { pageNum: pagina, pageSize: 50 });
    const l = i.data ?? [];
    out.push(...l);
    if (l.length < 50) break;
  }
  return out;
}

const site = (c: Conexao) => c.extras.site || "shein-br";

// ---------- pós-venda

type PosVendaShein = {
  aftersalesOrderNo: string; aftersalesOrderSubStatus?: number; aftersalesResolutionPlan?: number; orderNo?: string; requestTime?: string; updateTime?: string;
  goodsList?: { aftersalesReasonList?: { reason?: string }[]; goodsSettlePrice?: number }[]; costSummary?: { totalGoodsSettlePrice?: number };
};
const ENCERRADO = new Set([11, 12, 13]);
const REEMBOLSO = new Set([9, 12]);

export function devolucaoShein(x: PosVendaShein): DevolucaoNorm {
  const st = n(x.aftersalesOrderSubStatus);
  const plano = n(x.aftersalesResolutionPlan);
  const motivo = x.goodsList?.flatMap((g) => g.aftersalesReasonList ?? []).map((r) => r.reason).find(Boolean) ?? null;
  const valor = x.costSummary?.totalGoodsSettlePrice ?? (x.goodsList ?? []).reduce((t, g) => t + n(g.goodsSettlePrice), 0);
  return {
    externoId: x.aftersalesOrderNo, pedidoExterno: x.orderNo ?? null, tipo: plano === 2 ? "refund" : "return", situacao: `shein_${st}`, aberta: !ENCERRADO.has(st),
    // reembolso aceito, ou concluído com devolução/reembolso (não conta "reenvio" nem recusado)
    reembolsada: REEMBOLSO.has(st) && (plano === 1 || plano === 2 || !plano), motivo,
    detalhe: plano === 1 ? "Devolução com reembolso" : plano === 2 ? "Só reembolso" : plano === 3 ? "Pós-venda recusado" : plano === 4 ? "Reenvio" : null,
    valor: valor ? arred(n(valor)) : null, abertaEm: dataShein(x.requestTime) ?? new Date(), atualizadaEm: dataShein(x.updateTime ?? x.requestTime) ?? new Date(), dados: x,
  };
}

// ---------- publicar

type CategoriaArvore = { category_id: number; category_name?: string; children?: CategoriaArvore[] | null; last_category?: boolean; product_type_id?: number };
type AtributoShein = {
  attribute_id: number; attribute_name?: string; attribute_type?: number; attribute_label?: number; attribute_mode?: number; attribute_status?: number; data_dimension?: number;
  attribute_value_info_list?: { attribute_value?: string; attribute_value_id?: number }[] | null;
};

const semAcento = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const palavras = (t: string) => [...new Set(semAcento(t).split(/[^a-z0-9]+/).filter((w) => w.length >= 4))];

/** Folhas da árvore com o caminho ("Casa > Decoração > Vasos"). */
function folhas(l: CategoriaArvore[], pai = ""): { id: string; nome: string }[] {
  const out: { id: string; nome: string }[] = [];
  for (const x of l) {
    const nome = pai ? `${pai} > ${x.category_name ?? x.category_id}` : String(x.category_name ?? x.category_id);
    if (x.last_category || !x.children?.length) { if (x.product_type_id) out.push({ id: `${x.category_id}:${x.product_type_id}`, nome }); }
    else out.push(...folhas(x.children, nome));
  }
  return out;
}

const textoSimples = (t: string) => t.replace(/<[^>]+>/g, " ").replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}]/gu, "").replace(/[ \t]+/g, " ").trim();

// ---------- o adaptador

export const adaptadorShein: AdaptadorMarketplace = {
  canal: "SHEIN",

  linkAutorizacao(r, state) {
    return `${AUTORIZAR_SHEIN}?${new URLSearchParams({ appid: r.clientId, redirectUrl: Buffer.from(r.redirectUri).toString("base64"), state })}`;
  },

  lerRetorno(colado) {
    const s = colado.trim();
    if (!s) throw new MarketplaceError("Cole o endereço completo da página para onde a Shein levou você (tem tempToken=…)");
    let u: URL;
    try { u = new URL(/^https?:\/\//i.test(s) ? s.replace("#/", "") : `https://x/?${s.replace(/^\?/, "")}`); } catch { throw new MarketplaceError("Endereço inválido: cole o endereço completo da página final"); }
    const code = u.searchParams.get("tempToken") ?? u.searchParams.get("temptoken") ?? u.searchParams.get("code");
    if (!code) throw new MarketplaceError("O endereço colado não tem o tempToken. Clique em Conectar de novo (o tempToken vale 10 minutos)");
    return { code, state: u.searchParams.get("state") };
  },

  trocarCodigo: (r, code, transporte) => trocarToken(r, code, transporte),
  // o par openKeyId/secretKey não vence: a "renovação" só devolve o mesmo
  renovarToken: async (_r, refresh) => ({ access: refresh, refresh, expiraEm: new Date(Date.now() + 3650 * 86400_000) }),

  async loja(c) {
    const i = await ok<{ storeInfo?: { storeName?: string; supplierId?: number; storeStatus?: number } }>(c, "/open-api/openapi-business-backend/query-store-info");
    const id = i.storeInfo?.supplierId;
    if (!id) throw new MarketplaceError("A Shein não devolveu a loja autorizada");
    const sites = await ok<{ data?: { main_site?: string; sub_site_list?: { site_abbr?: string; currency?: string; site_status?: number }[] }[] }>(c, "/open-api/goods/query-site-list").catch(() => ({ data: [] }));
    const principal = (sites.data ?? []).find((s) => (s.sub_site_list ?? []).some((x) => x.currency === "BRL" && x.site_status === 1)) ?? sites.data?.[0];
    const sub = principal?.sub_site_list?.find((x) => x.currency === "BRL" && x.site_status === 1) ?? principal?.sub_site_list?.find((x) => x.site_status === 1);
    const armazens = await ok<{ list?: { warehouseCode?: string; warehouseType?: string | number; saleCountryList?: string[] }[] }>(c, "/open-api/msc/warehouse/list", {}, "GET").catch(() => ({ list: [] }));
    const proprios = (armazens.list ?? []).filter((w) => String(w.warehouseType) === "1");
    const armazem = proprios.find((w) => (w.saleCountryList ?? []).includes("BR")) ?? proprios[0];
    return {
      contaId: String(id), contaNome: i.storeInfo?.storeName || `Loja ${id}`,
      extras: { site: sub?.site_abbr ?? "shein-br", siteMoeda: sub?.currency ?? "BRL", sitePrincipal: principal?.main_site ?? "shein", armazem: proprios.length > 1 ? armazem?.warehouseCode ?? "" : "" },
    };
  },

  async pedidosAlterados(c, de, ate) {
    const nums = new Set<string>();
    for (let ini = de.getTime(); ini < ate.getTime(); ini += 48 * 3600_000) {
      const fim = new Date(Math.min(ate.getTime(), ini + 48 * 3600_000 - 1000));
      for (let pagina = 1; pagina <= 300; pagina++) {
        const i = await ok<{ count?: number; orderList?: { orderNo: string }[] }>(c, "/open-api/order/order-list", {
          queryType: 2, startTime: horaPequim(new Date(ini)), endTime: horaPequim(fim), page: pagina, pageSize: 30,
        });
        for (const o of i.orderList ?? []) nums.add(o.orderNo);
        if ((i.orderList ?? []).length < 30) break;
      }
    }
    return adaptadorShein.pedidos(c, [...nums]);
  },

  async pedidos(c, ids) {
    const out: PedidoNorm[] = [];
    for (let k = 0; k < ids.length; k += 30) {
      const l = await ok<PedidoShein[] | PedidoShein>(c, "/open-api/order/order-detail", { orderNoList: ids.slice(k, k + 30) });
      for (const o of Array.isArray(l) ? l : [l]) if (o?.orderNo) out.push(traduzirPedidoShein(o));
    }
    return out;
  },

  async repasses(c, de, ate) {
    const porPedido = new Map<string, ConferenciaShein[]>();
    for (let ini = de.getTime(); ini < ate.getTime(); ini += 7 * 86400_000) {
      const fim = new Date(Math.min(ate.getTime(), ini + 7 * 86400_000 - 1000));
      for (let pagina = 1; pagina <= 300; pagina++) {
        const i = await ok<{ count?: number; list?: ConferenciaShein[] }>(c, "/open-api/finance/get-check-order-list", {
          startAddTime: horaPequim(new Date(ini)), endAddTime: horaPequim(fim), page: pagina, pageSize: 30,
        });
        for (const x of i.list ?? []) if (x.bzOrderNo) porPedido.set(x.bzOrderNo, [...(porPedido.get(x.bzOrderNo) ?? []).filter((y) => y.checkOrderNo !== x.checkOrderNo), x]);
        if ((i.list ?? []).length < 30) break;
      }
    }
    const out: RepasseNorm[] = [];
    for (const [pedido, l] of porPedido) {
      const r = repasseShein(pedido, l);
      if (r && r.liberadoEm <= ate) out.push(r);
    }
    return out;
  },

  async anuncios(c) {
    const lista = await produtos(c);
    const out: AnuncioNorm[] = [];
    const s = site(c);
    for (const spu of [...new Set(lista.map((x) => x.spuName))]) {
      const d = await ok<SpuShein>(c, "/open-api/goods/spu-info", { languageList: [IDIOMA], spuName: spu });
      for (const skc of d.skcInfoList ?? []) {
        const prateleira = (skc.shelfStatusInfoList ?? []).find((x) => x.siteAbbr === s) ?? skc.shelfStatusInfoList?.[0];
        for (const sku of skc.skuInfoList ?? []) {
          const p = (sku.priceInfoList ?? []).find((x) => x.site === s) ?? sku.priceInfoList?.[0];
          out.push({
            anuncioId: sku.skuCode, variacaoId: skc.skcName, titulo: nomePt(skc.productMultiNameList) ?? nomePt(d.productMultiNameList) ?? sku.skuCode, sku: sku.supplierSku?.trim() || null,
            status: prateleira ? (n(prateleira.shelfStatus) === 1 ? "active" : "paused") : "inactive", preco: n(p?.specialPrice) || n(p?.basePrice), estoque: null,
            categoriaId: d.categoryId != null ? String(d.categoryId) : null, imagem: skc.skcImageInfoList?.[0]?.imageUrl ?? null,
          });
        }
      }
    }
    // estoque virtual do vendedor, de 100 em 100 SKUs
    for (let k = 0; k < out.length; k += 100) {
      const bloco = out.slice(k, k + 100);
      const i = await ok<{ goodsInventory?: { skuList?: { skuCode: string; totalUsableInventory?: number }[] }[] }>(c, "/open-api/stock/stock-query", {
        skuCodeList: bloco.map((a) => a.anuncioId), warehouseType: "2",
      }).catch(() => ({ goodsInventory: [] }));
      const qtd = new Map((i.goodsInventory ?? []).flatMap((g) => g.skuList ?? []).map((x) => [x.skuCode, n(x.totalUsableInventory)]));
      for (const a of bloco) a.estoque = qtd.get(a.anuncioId) ?? null;
    }
    return out;
  },

  async alterarPreco(c, a, preco) {
    const i = await ok<{ data?: { success?: boolean; message?: string; status?: number }[] }>(c, "/open-api/openapi-business-backend/product/price/save", {
      productPriceList: [{ productCode: a.anuncioId, currencyCode: c.extras.siteMoeda || "BRL", shopPrice: arred(preco), site: site(c) }],
    });
    const r = i.data?.[0];
    if (r && (r.success === false || n(r.status) === 0)) throw new MarketplaceError(`Shein recusou o preço: ${r.message ?? "sem motivo"}`);
  },

  async pausar(c, anuncioId, pausar, _preco, variacaoId) {
    if (!variacaoId) throw new MarketplaceError("Importe os anúncios da Shein de novo antes de pausar (falta a SKC)");
    const i = await ok<{ failure_count?: number; failure_results?: { msg?: string }[] }>(c, "/open-api/goods/modify-skc-shelf", {
      skc_site_info_list: [{ shelf_state: pausar ? 2 : 1, site_list: [site(c)], skc_name: variacaoId }],
    });
    if (n(i.failure_count) > 0) throw new MarketplaceError(`Shein: ${i.failure_results?.[0]?.msg ?? "não foi possível mudar"} (${anuncioId}). A Shein exige 20 minutos entre duas mudanças da mesma SKC`);
  },

  async enviarEstoque(c, a, qtd) {
    const i = await ok<{ failedList?: { reason?: string }[] }>(c, "/open-api/stock/change-inventory/v2", {
      updateSkuInventoryQuantityRequests: [{
        idempotencyKey: `mxerp-${a.anuncioId}-${Date.now()}`, skuCode: a.anuncioId, invType: "VI", changeType: "OVERWRITE", changeQuantity: Math.max(0, Math.floor(qtd)),
        ...(c.extras.armazem ? { warehouseCode: c.extras.armazem } : {}), changeReason: "MXERP",
      }],
    });
    if (i.failedList?.length) throw new MarketplaceError(`Shein recusou o estoque de ${a.anuncioId}: ${i.failedList[0].reason ?? ""}`);
  },

  async categorias(c, titulo) {
    const i = await ok<{ data?: CategoriaArvore[] }>(c, "/open-api/goods/query-category-tree");
    const todas = folhas(i.data ?? []);
    const busca = palavras(titulo);
    const texto = semAcento(titulo.trim());
    const pontos = (nome: string) => {
      const ult = semAcento(nome.split(" > ").pop() ?? "");
      const tudo = semAcento(nome);
      return (texto && (ult === texto || ult.includes(texto)) ? 10 : 0) + busca.reduce((t, w) => t + (ult.includes(w) ? 3 : tudo.includes(w) ? 1 : 0), 0);
    };
    return todas.map((x) => ({ ...x, p: pontos(x.nome) })).filter((x) => x.p > 0).sort((a, b) => b.p - a.p).slice(0, 15).map(({ id, nome }): CategoriaNorm => ({ id, nome }));
  },

  async atributos(c, categoriaId) {
    const tipo = Number(categoriaId.split(":")[1]);
    if (!tipo) throw new MarketplaceError("Escolha a categoria da Shein pela busca (o código tem a categoria e o tipo de produto)");
    const i = await ok<{ data?: { attribute_infos?: AtributoShein[] }[] }>(c, "/open-api/goods/query-attribute-template", { product_type_id_list: [tipo] });
    const l = i.data?.[0]?.attribute_infos ?? [];
    const valores = (a: AtributoShein) => (a.attribute_value_info_list ?? []).slice(0, 300).map((v) => ({ id: String(v.attribute_value_id), nome: v.attribute_value ?? String(v.attribute_value_id) }));
    const principal = l.filter((a) => a.attribute_type === 1 && a.attribute_label === 1);
    const out: AtributoNorm[] = principal.slice(0, 1).map((a) => ({ id: `v:${a.attribute_id}`, nome: `${a.attribute_name ?? a.attribute_id} (variação do anúncio)`, obrigatorio: true, valores: valores(a) }));
    const doProduto = l.filter((a) => (a.attribute_type === 3 || a.attribute_type === 4) && (a.data_dimension ?? 1) === 1 && a.attribute_status !== 1);
    for (const a of [...doProduto.filter((x) => x.attribute_status === 3), ...doProduto.filter((x) => x.attribute_status !== 3).slice(0, 25)]) {
      out.push({ id: `${a.attribute_mode === 0 || a.attribute_mode === 4 ? "t" : "p"}:${a.attribute_id}`, nome: a.attribute_name ?? String(a.attribute_id), obrigatorio: a.attribute_status === 3, valores: valores(a) });
    }
    const tamanhos = l.filter((a) => a.attribute_type === 2 && a.attribute_status === 3);
    if (tamanhos.length) out.push(...tamanhos.map((a) => ({ id: `t2:${a.attribute_id}`, nome: `${a.attribute_name ?? a.attribute_id} (medida, número)`, obrigatorio: true, valores: [] })));
    return out;
  },

  async publicar(c, d, p, attrs) {
    const [categoria, tipo] = d.categoriaId.split(":").map(Number);
    if (!categoria || !tipo) throw new MarketplaceError("Escolha a categoria da Shein pela busca");
    if (!p.fotos.length) throw new MarketplaceError(`O produto ${p.codigo} não tem foto`);
    const regras = await ok<{ fill_in_standard_list?: { field_key: string; required?: boolean; show?: boolean }[]; default_language?: string; supplier_code_in_spu_dimension?: boolean }>(
      c, "/open-api/goods/query-publish-fill-in-standard", { category_id: categoria },
    );
    const regra = (k: string) => regras.fill_in_standard_list?.find((x) => x.field_key === k);
    const idioma = regras.default_language || IDIOMA;
    let marca: string | null = null;
    if (regra("brand_code")?.show !== false && p.marca.trim()) {
      const b = await ok<{ data?: { brand_code?: string; brand_name?: string }[] }>(c, "/open-api/goods/query-brand-list").catch(() => ({ data: [] }));
      marca = b.data?.find((x) => semAcento(x.brand_name ?? "") === semAcento(p.marca.trim()))?.brand_code ?? null;
    }
    if (regra("brand_code")?.required && !marca) throw new MarketplaceError(`A Shein exige marca cadastrada na loja para esta categoria: a marca "${p.marca || "(vazia)"}" do produto ${p.codigo} não está na lista de marcas da sua loja`);

    // variação principal da SKC (ex.: cor) e atributos
    const v = Object.entries(d.atributos).find(([id, val]) => id.startsWith("v:") && val?.trim());
    const defV = attrs.find((a) => a.id.startsWith("v:"));
    if (!v && defV) throw new MarketplaceError(`Escolha "${defV.nome}": a Shein exige a variação principal do anúncio`);
    const idValor = (id: string, val: string) => {
      const a = attrs.find((x) => x.id === id);
      return Number(a?.valores.find((x) => x.id === val.trim() || semAcento(x.nome) === semAcento(val))?.id ?? val.trim());
    };
    const faltando = attrs.filter((a) => a.obrigatorio && !d.atributos[a.id]?.trim()).map((a) => a.nome);
    if (faltando.length) throw new MarketplaceError(`Preencha os campos obrigatórios da Shein: ${faltando.join(", ")}`);
    const produtoAttrs = Object.entries(d.atributos).filter(([id, val]) => /^[pt]:/.test(id) && val?.trim()).map(([id, val]) => {
      const attrId = Number(id.slice(2));
      return id.startsWith("t:") ? { attribute_id: attrId, attribute_extra_value: val.trim() } : { attribute_id: attrId, attribute_value_id: idValor(id, val) };
    });
    const medidas = Object.entries(d.atributos).filter(([id, val]) => id.startsWith("t2:") && val?.trim()).map(([id, val]) => ({ attribute_id: Number(id.slice(3)), attribute_extra_value: val.trim().replace(",", ".") }));

    // fotos: a Shein baixa do link assinado do ERP e devolve o endereço dela
    const base = await enderecoPublico(c.r.redirectUri);
    const imagens: { image_sort: number; image_type: number; image_url: string }[] = [];
    for (const [k, f] of p.fotos.slice(0, 11).entries()) {
      const tipoImg = k === 0 ? 1 : 2;
      const t = await ok<{ transformed?: string; failure_reason?: string }>(c, "/open-api/goods/transform-pic", { image_type: tipoImg, original_url: linkFoto(base, f.id) });
      if (!t.transformed) throw new MarketplaceError(`A Shein recusou a foto ${f.nome}: ${t.failure_reason ?? "fora do padrão"}. Use foto quadrada (900 a 2200 px) ou 1340×1785 px, até 3 MB`);
      imagens.push({ image_sort: k + 1, image_type: tipoImg, image_url: t.transformed });
    }
    const gtin = p.gtin?.replace(/\D/g, "") || "";
    const m = p.medidas;
    const sku = {
      supplier_sku: p.codigo, mall_state: 1, weight: Math.max(1, Math.round(p.pesoKg * 1000)), weight_unit: "g", length_width_height_unit: "cm",
      height: String(Math.max(1, m?.altura ?? 1)), length: String(Math.max(1, m?.comprimento ?? 1)), width: String(Math.max(1, m?.largura ?? 1)),
      price_info_list: [{ base_price: arred(d.preco), currency: c.extras.siteMoeda || "BRL", sub_site: site(c) }],
      stock_info_list: [{ inventory_num: Math.min(99999, Math.max(0, Math.floor(d.quantidade))), ...(c.extras.armazem ? { supplier_warehouse_id: c.extras.armazem } : {}) }],
      ...(gtin.length >= 8 && regra("supplier_barcode")?.show !== false ? { supplier_barcode: { barcode: gtin, barcode_type: gtin.length === 12 ? "UPC" : "EAN" } } : {}),
    };
    const noSpu = regras.supplier_code_in_spu_dimension === true;
    const corpo = {
      category_id: categoria, product_type_id: tipo, source_system: "OpenAPI", suit_flag: "0", ...(marca ? { brand_code: marca } : {}), ...(noSpu ? { supplier_code: p.codigo } : {}),
      multi_language_name_list: [{ language: idioma, name: d.titulo.trim().slice(0, 200) }],
      multi_language_desc_list: [{ language: idioma, name: textoSimples(d.descricao || p.nome).slice(0, 5000) || p.nome }],
      product_attribute_list: produtoAttrs, ...(medidas.length ? { size_attribute_list: medidas } : {}),
      site_list: [{ main_site: c.extras.sitePrincipal || "shein", sub_site_list: [site(c)] }],
      skc_list: [{
        ...(noSpu ? {} : { supplier_code: p.codigo }), image_info: { image_info_list: imagens }, sku_list: [sku],
        ...(v ? { sale_attribute: { attribute_id: Number(v[0].slice(2)), attribute_value_id: idValor(v[0], v[1]) } } : {}),
      }],
    };
    const r = await ok<{ success?: boolean; spu_name?: string; skc_list?: { skc_name?: string; sku_list?: { sku_code?: string }[] }[]; pre_valid_result?: { messages?: string | string[]; module?: string }[] }>(
      c, "/open-api/goods/product/publishOrEdit", corpo,
    );
    if (r.success === false) {
      const msgs = (r.pre_valid_result ?? []).map((x) => `${x.module ? `${x.module}: ` : ""}${Array.isArray(x.messages) ? x.messages.join("; ") : x.messages ?? ""}`).filter(Boolean);
      throw new MarketplaceError(`A Shein recusou o produto ${p.codigo}: ${msgs.join(" | ") || "sem motivo informado"}`);
    }
    return { anuncioId: r.skc_list?.[0]?.sku_list?.[0]?.sku_code ?? p.codigo, status: "under_review" };
  },

  async devolucoes(c, de, ate) {
    // janelas de 48 horas; olhamos os últimos 10 dias (o que muda antes disso já foi atualizado nas buscas anteriores)
    const ini0 = Math.max(de.getTime(), ate.getTime() - 10 * 86400_000);
    const nums = new Set<string>();
    for (let ini = ini0; ini < ate.getTime(); ini += 48 * 3600_000) {
      const fim = new Date(Math.min(ate.getTime(), ini + 48 * 3600_000 - 1000));
      for (let pagina = 1; pagina <= 100; pagina++) {
        const i = await ok<{ list?: { aftersalesOrderNo: string }[] }>(c, "/open-api/after-sales-order/list", { queryType: 2, startTime: horaPequim(new Date(ini)), endTime: horaPequim(fim), page: pagina, pageSize: 30 });
        for (const x of i.list ?? []) nums.add(x.aftersalesOrderNo);
        if ((i.list ?? []).length < 30) break;
      }
    }
    const out: DevolucaoNorm[] = [];
    const lista = [...nums];
    for (let k = 0; k < lista.length; k += 10) {
      const l = await ok<PosVendaShein[] | PosVendaShein>(c, "/open-api/after-sales-order/details", { aftersalesOrderNos: lista.slice(k, k + 10) });
      for (const x of Array.isArray(l) ? l : [l]) if (x?.aftersalesOrderNo) out.push(devolucaoShein(x));
    }
    return out;
  },

  notificacao() {
    return null; // avisos da Shein vêm cifrados: busca de hora em hora
  },
};
