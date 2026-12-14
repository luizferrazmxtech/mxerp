import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { createCipheriv, createHmac } from "node:crypto";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;
process.env.CHAVE_SEGREDOS ??= "chave-de-teste-da-shein-12345678";

const { prisma } = await import("@/lib/db");
const est = await import("@/lib/estoque/estoque");
const motor = await import("@/lib/marketplaces/motor/motor");
const anuncios = await import("@/lib/marketplaces/motor/anuncios");
const atend = await import("@/lib/marketplaces/motor/atendimento");
const shn = await import("@/lib/marketplaces/shein/shein");
type PedidoShein = import("@/lib/marketplaces/shein/shein").PedidoShein;
type ConferenciaShein = import("@/lib/marketplaces/shein/shein").ConferenciaShein;

const APP_ID = "app-shein";
const APP_SECRET = "segredo-do-app-shein";
const OPEN_KEY = "open-key-loja";
const SECRET_LOJA = "segredo-da-loja";
const REDIRECT = "https://erp.exemplo.com.br/api/marketplaces/shein/callback";

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

const cifrarComoShein = (texto: string, chaveApp: string) => {
  const chave = Buffer.alloc(16);
  Buffer.from(chaveApp).copy(chave, 0, 0, 16);
  const c = createCipheriv("aes-128-cbc", chave, Buffer.from("space-station-de"));
  return Buffer.concat([c.update(texto, "utf8"), c.final()]).toString("base64");
};

/** Assinatura esperada (refeita do lado da "Shein" com o aleatório que veio no começo). */
const assinaturaOk = (assinatura: string, chave: string, id: string, ts: string, caminho: string) => {
  const al = assinatura.slice(0, 5);
  return assinatura === al + Buffer.from(createHmac("sha256", chave + al).update(`${id}&${ts}&${caminho}`).digest("hex")).toString("base64");
};

const pequim = (iso: string) => new Date(new Date(iso).getTime() + 8 * 3600_000).toISOString().slice(0, 19).replace("T", " ");

/** Open Platform de mentira: confere a assinatura de toda chamada e responde como a Shein. */
function sheinFalsa() {
  const pedidos = new Map<string, PedidoShein>();
  const conferencias: ConferenciaShein[] = [];
  const posVenda: Record<string, unknown>[] = [];
  const skus = new Map<string, { spu: string; skc: string; preco: number; estoque: number; noAr: boolean; supplierSku: string }>();
  const publicados: Record<string, unknown>[] = [];
  const fotos: string[] = [];
  const chamadas: string[] = [];
  const janelasPedido: [string, string][] = [];
  const transporte = async (metodo: string, url: string, h: Record<string, string>, corpo: string | FormData | null) => {
    const u = new globalThis.URL(url);
    const caminho = u.pathname;
    chamadas.push(`${metodo} ${caminho}`);
    const resp = (info: unknown, code = "0", msg = "OK") => ({ status: 200, corpo: JSON.stringify({ code, msg, info }) });
    const b = corpo ? JSON.parse(String(corpo)) : {};
    if (caminho === "/open-api/auth/get-by-token") {
      if (h["x-lt-appid"] !== APP_ID || !assinaturaOk(h["x-lt-signature"], APP_SECRET, APP_ID, h["x-lt-timestamp"], caminho)) return resp(null, "10001", "assinatura");
      if (b.tempToken !== "TEMP-1") return resp(null, "20001", "tempToken inválido");
      return resp({ openKeyId: OPEN_KEY, secretKey: cifrarComoShein(SECRET_LOJA, APP_SECRET), appid: APP_ID, supplierId: 777 });
    }
    if (h["x-lt-openKeyId"] !== OPEN_KEY || !assinaturaOk(h["x-lt-signature"], SECRET_LOJA, OPEN_KEY, h["x-lt-timestamp"], caminho)) return resp(null, "10001", "assinatura inválida");
    switch (caminho) {
      case "/open-api/openapi-business-backend/query-store-info": return resp({ storeInfo: { storeName: "MXTECH 3D Shein", supplierId: 777, storeStatus: 1 } });
      case "/open-api/goods/query-site-list": return resp({ data: [{ main_site: "shein", sub_site_list: [{ site_abbr: "shein-br", currency: "BRL", site_status: 1 }] }] });
      case "/open-api/msc/warehouse/list": return resp({ list: [{ warehouseCode: "WH1", warehouseType: "1", saleCountryList: ["BR"] }] });
      case "/open-api/order/order-list": {
        janelasPedido.push([b.startTime, b.endTime]);
        const l = [...pedidos.values()].filter((p) => p.orderMsgUpdateTime! >= b.startTime && p.orderMsgUpdateTime! <= b.endTime);
        return resp({ count: l.length, orderList: l.slice((b.page - 1) * 30, b.page * 30).map((p) => ({ orderNo: p.orderNo })) });
      }
      case "/open-api/order/order-detail": return resp((b.orderNoList as string[]).map((x) => pedidos.get(x)).filter(Boolean));
      case "/open-api/finance/get-check-order-list": return resp({ count: conferencias.length, list: b.page === 1 ? conferencias : [] });
      case "/open-api/openapi-business-backend/product/query": {
        const porSkc = new Map<string, { spuName: string; skcName: string; skuCodeList: string[] }>();
        for (const [code, s] of skus) { const x = porSkc.get(s.skc) ?? { spuName: s.spu, skcName: s.skc, skuCodeList: [] }; x.skuCodeList.push(code); porSkc.set(s.skc, x); }
        return resp({ data: b.pageNum === 1 ? [...porSkc.values()] : [] });
      }
      case "/open-api/goods/spu-info": {
        const l = [...skus].filter(([, s]) => s.spu === b.spuName);
        return resp({
          categoryId: 1234, productMultiNameList: [{ language: "pt-BR", productName: "Vaso geométrico 3D" }],
          skcInfoList: [...new Set(l.map(([, s]) => s.skc))].map((skc) => ({
            skcName: skc, shelfStatusInfoList: [{ siteAbbr: "shein-br", shelfStatus: l.find(([, s]) => s.skc === skc)![1].noAr ? 1 : 0 }], skcImageInfoList: [{ imageUrl: "https://img.shein/x.jpg" }],
            skuInfoList: l.filter(([, s]) => s.skc === skc).map(([code, s]) => ({ skuCode: code, supplierSku: s.supplierSku, priceInfoList: [{ site: "shein-br", basePrice: s.preco, specialPrice: null }] })),
          })),
        });
      }
      case "/open-api/stock/stock-query": return resp({ goodsInventory: [{ skuList: (b.skuCodeList as string[]).map((x) => ({ skuCode: x, totalUsableInventory: skus.get(x)?.estoque ?? 0 })) }] });
      case "/open-api/openapi-business-backend/product/price/save": {
        const p = b.productPriceList[0];
        if (p.site !== "shein-br" || p.currencyCode !== "BRL") return resp(null, "400", "site");
        skus.get(p.productCode)!.preco = p.shopPrice;
        return resp({ data: [{ success: true, status: 1, productCode: p.productCode }] });
      }
      case "/open-api/goods/modify-skc-shelf": {
        const x = b.skc_site_info_list[0];
        for (const s of skus.values()) if (s.skc === x.skc_name) s.noAr = x.shelf_state === 1;
        return resp({ success_count: 1, failure_count: 0, total_count: 1 });
      }
      case "/open-api/stock/change-inventory/v2": {
        const x = b.updateSkuInventoryQuantityRequests[0];
        if (x.changeType !== "OVERWRITE" || x.invType !== "VI" || !x.idempotencyKey) return resp(null, "400", "corpo");
        skus.get(x.skuCode)!.estoque = x.changeQuantity;
        return resp({ failedList: [] });
      }
      case "/open-api/goods/query-category-tree":
        return resp({ data: [{ category_id: 1, category_name: "Casa", last_category: false, children: [{ category_id: 1234, category_name: "Vasos decorativos", last_category: true, product_type_id: 55 }, { category_id: 1235, category_name: "Almofadas", last_category: true, product_type_id: 56 }] }] });
      case "/open-api/goods/query-attribute-template":
        return resp({ data: [{ product_type_id: 55, attribute_infos: [
          { attribute_id: 27, attribute_name: "Cor", attribute_type: 1, attribute_label: 1, attribute_mode: 3, attribute_status: 3, attribute_value_info_list: [{ attribute_value_id: 101, attribute_value: "Branco" }, { attribute_value_id: 102, attribute_value: "Preto" }] },
          { attribute_id: 160, attribute_name: "Material", attribute_type: 3, attribute_mode: 3, attribute_status: 3, data_dimension: 1, attribute_value_info_list: [{ attribute_value_id: 900, attribute_value: "Plástico" }] },
          { attribute_id: 161, attribute_name: "Observação", attribute_type: 3, attribute_mode: 0, attribute_status: 2, data_dimension: 1 },
        ] }] });
      case "/open-api/goods/query-publish-fill-in-standard": return resp({ default_language: "pt-BR", supplier_code_in_spu_dimension: false, fill_in_standard_list: [{ field_key: "brand_code", required: false, show: true }] });
      case "/open-api/goods/query-brand-list": return resp({ data: [{ brand_code: "BR9", brand_name: "MXTECH 3D" }] });
      case "/open-api/goods/transform-pic": fotos.push(b.original_url); return resp({ original: b.original_url, transformed: `https://img.ltwebstatic.com/${fotos.length}.jpg` });
      case "/open-api/goods/product/publishOrEdit": {
        publicados.push(b);
        if (!b.skc_list?.[0]?.sale_attribute) return resp({ success: false, pre_valid_result: [{ module: "skc", messages: ["sale attribute required"] }] });
        return resp({ success: true, spu_name: "SPU1", skc_list: [{ skc_name: "SKC1", sku_list: [{ sku_code: "SKU-NOVO", supplier_sku: b.skc_list[0].sku_list[0].supplier_sku }] }] });
      }
      case "/open-api/after-sales-order/list": return resp({ count: posVenda.length, list: b.page === 1 ? posVenda.map((x) => ({ aftersalesOrderNo: x.aftersalesOrderNo })) : [] });
      case "/open-api/after-sales-order/details": return resp(posVenda.filter((x) => (b.aftersalesOrderNos as string[]).includes(String(x.aftersalesOrderNo))));
    }
    return resp(null, "404", caminho);
  };
  return { pedidos, conferencias, posVenda, skus, publicados, fotos, chamadas, janelasPedido, transporte };
}

let prod = "";
const iso = (d: Date) => d.toISOString().slice(0, 10);

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "PedidoMarketplace","ReclamacaoMarketplace","AnuncioMarketplace","IntegracaoMarketplace","Anexo","Lancamento","VendaItem","Venda","Reserva","MovimentoEstoque","Saldo","Produto","Local","Deposito","Pessoa","Sequencia" CASCADE`);
  await prisma.situacaoVendaConfig.updateMany({ data: { bloqueados: [], permiteEdicao: true } });
  const dep = await prisma.deposito.create({ data: { nome: "Loja" } });
  const loc = (await prisma.local.create({ data: { depositoId: dep.id, codigo: "A-01" } })).id;
  prod = (await prisma.produto.create({ data: { codigo: "3D-VASO", nome: "Vaso impresso 3D", precoVenda: 39.9, custo: 8, localPadraoId: loc } })).id;
  await prisma.$transaction((tx) => est.entrada(tx, { produtoId: prod, localId: loc, quantidade: 10, origemTipo: "IMPLANTACAO" }));
  await motor.salvarConfig("SHEIN", {
    ativo: true, clientId: APP_ID, segredo: APP_SECRET, extra: "", redirectUri: REDIRECT, empresaId: "", contaBancariaId: "", situacaoVendaId: "", formaPagamentoId: "", canalVenda: "",
    importarDesde: "2026-12-01", cancelarAuto: true, sincronizarAuto: true, diasLiberacao: "30",
  });
});

async function conectar(f: ReturnType<typeof sheinFalsa>) {
  const link = await motor.linkAutorizacao("SHEIN");
  const state = new globalThis.URLSearchParams(link.split("?")[1]).get("state");
  return motor.conectar("SHEIN", `${REDIRECT}?tempToken=TEMP-1&state=${state}`, { transporte: f.transporte });
}

/** pedido com 2 unidades do mesmo SKU (a Shein manda uma linha por unidade) */
const pedido = (no: string, status = 2, atualizado = "2026-12-05T13:05:00Z"): PedidoShein => ({
  orderNo: no, orderStatus: status, orderTime: "2026-12-05T21:00:00.000+0800", paymentTime: "2026-12-05T21:01:00.000+0800", orderMsgUpdateTime: pequim(atualizado), salesSite: "shein-br",
  orderGoodsInfoList: [1, 2].map((k) => ({ goodsId: k, skuCode: "SKU-VASO", skc: "SKC-VASO", sellerSku: "3D-VASO", goodsTitle: "Vaso geométrico 3D", goodsExchangeTag: 1, sellerCurrencyPrice: 44.9, sellerCurrencyDiscountPrice: 39.9 })),
});

describe("Shein", () => {
  it("assinatura e chave da loja como na documentação", () => {
    const s = shn.assinarShein("test", "openKey", "1583398764000", "/open-api/order/order-list", "1aa34");
    expect(s.startsWith("1aa34")).toBe(true);
    expect(Buffer.from(s.slice(5), "base64").toString()).toMatch(/^[0-9a-f]{64}$/);
    expect(shn.decifrarSegredoShein(cifrarComoShein("abc", APP_SECRET), APP_SECRET)).toBe("abc");
    expect(shn.horaPequim(new Date("2026-12-05T13:00:00Z"))).toBe("2026-12-05 21:00:00");
    expect(shn.dataShein("2026-12-05 21:00:00")?.toISOString()).toBe("2026-12-05T13:00:00.000Z");
    expect(shn.dataShein("2026-12-05T21:00:00.000+0800")?.toISOString()).toBe("2026-12-05T13:00:00.000Z");
  });

  it("autoriza pelo link (tempToken), abre a chave da loja e lê site e loja", async () => {
    const f = sheinFalsa();
    const link = await motor.linkAutorizacao("SHEIN");
    expect(link.startsWith("https://openapi-sem.sheincorp.com/#/empower?")).toBe(true);
    const q = new globalThis.URLSearchParams(link.split("?")[1]);
    expect(q.get("appid")).toBe(APP_ID);
    expect(Buffer.from(q.get("redirectUrl")!, "base64").toString()).toBe(REDIRECT);
    expect(await conectar(f)).toEqual({ contaId: "777", contaNome: "MXTECH 3D Shein" });
    const r = await prisma.integracaoMarketplace.findUniqueOrThrow({ where: { id: "SHEIN" } });
    expect(r.accessTokenCifrado).toMatch(/^v1:/);
    expect(r.extras).toMatchObject({ site: "shein-br", siteMoeda: "BRL", sitePrincipal: "shein" });
  });

  it("pedido vira venda (uma linha por unidade, preço com desconto); repasse pago baixa a conta; reembolsado cancela", async () => {
    const f = sheinFalsa();
    await conectar(f);
    f.pedidos.set("GSO1", pedido("GSO1"));
    expect(await motor.sincronizar("SHEIN", { transporte: f.transporte, agora: new Date("2026-12-06T12:00:00Z") })).toMatchObject({ pedidos: 1, vendas: 1, erros: [] });
    expect(f.janelasPedido.every(([a, b]) => new Date(`${b.replace(" ", "T")}+08:00`).getTime() - new Date(`${a.replace(" ", "T")}+08:00`).getTime() <= 48 * 3600_000)).toBe(true);
    const p = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { canal_externoId: { canal: "SHEIN", externoId: "GSO1" } } });
    const v = await prisma.venda.findUniqueOrThrow({ where: { id: p.vendaId! }, include: { itens: true, cliente: true } });
    expect(v.itens).toHaveLength(1);
    expect(Number(v.itens[0].quantidade)).toBe(2);
    expect(Number(v.itens[0].valorUnit)).toBe(39.9);
    expect(v.cliente?.nome).toBe("Comprador Shein");
    const [l] = await prisma.lancamento.findMany({ where: { origemTipo: "VENDA", origemId: v.id } });

    f.conferencias.push({ bzOrderNo: "GSO1", checkOrderNo: "C1", checkStatus: 2, estimateIncomeMoneyTotal: 67.03, incomeExpenditureType: 1 });
    expect(await motor.sincronizar("SHEIN", { transporte: f.transporte, agora: new Date("2026-12-20T12:00:00Z") })).toMatchObject({ baixas: 0, erros: [] });
    f.conferencias[0].checkStatus = 3;
    f.conferencias[0].completedPayTime = "2026-12-22 20:00:00"; // Pequim = 09h no Brasil
    expect(await motor.sincronizar("SHEIN", { transporte: f.transporte, agora: new Date("2026-12-23T12:00:00Z") })).toMatchObject({ baixas: 1, erros: [] });
    const pago = await prisma.lancamento.findUniqueOrThrow({ where: { id: l.id } });
    expect(iso(pago.pagoEm!)).toBe("2026-12-22");
    const tarifa = await prisma.lancamento.findFirstOrThrow({ where: { tipo: "PAGAR" } });
    expect(Number(tarifa.valor)).toBe(12.77);

    f.pedidos.set("GSO2", pedido("GSO2", 2, "2026-12-24T10:00:00Z"));
    await motor.sincronizar("SHEIN", { transporte: f.transporte, agora: new Date("2026-12-24T12:00:00Z") });
    // o segundo pedido vai para o mesmo cliente "Comprador Shein"
    const v2 = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { canal_externoId: { canal: "SHEIN", externoId: "GSO2" } } });
    expect((await prisma.venda.findUniqueOrThrow({ where: { id: v2.vendaId! } })).clienteId).toBe(v.clienteId);
    f.pedidos.set("GSO2", pedido("GSO2", 6, "2026-12-25T10:00:00Z"));
    await motor.sincronizar("SHEIN", { transporte: f.transporte, agora: new Date("2026-12-25T12:00:00Z") });
    expect((await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { canal_externoId: { canal: "SHEIN", externoId: "GSO2" } } })).etapa).toBe("CANCELADO");
  });

  it("anúncios: importa SKU com SKC, preço e estoque; muda preço, estoque e pausa a SKC", async () => {
    const f = sheinFalsa();
    await conectar(f);
    f.skus.set("SKU-VASO", { spu: "SPU-V", skc: "SKC-VASO", preco: 39.9, estoque: 3, noAr: true, supplierSku: "3D-VASO" });
    await anuncios.importarAnuncios("SHEIN", { transporte: f.transporte });
    const a = await prisma.anuncioMarketplace.findFirstOrThrow({ where: { canal: "SHEIN" } });
    expect(a).toMatchObject({ anuncioId: "SKU-VASO", variacaoId: "SKC-VASO", produtoId: prod, status: "active", estoqueCanal: 3 });
    await anuncios.alterarAnuncio(a.id, { preco: 44.9 }, { transporte: f.transporte });
    expect(f.skus.get("SKU-VASO")!.preco).toBe(44.9);
    await prisma.integracaoMarketplace.update({ where: { id: "SHEIN" }, data: { sincronizarEstoque: true } });
    expect(await anuncios.sincronizarEstoque("SHEIN", { transporte: f.transporte })).toMatchObject({ enviados: 1, erros: [] });
    expect(f.skus.get("SKU-VASO")!.estoque).toBe(10);
    await anuncios.alterarAnuncio(a.id, { status: "paused" }, { transporte: f.transporte });
    expect(f.skus.get("SKU-VASO")!.noAr).toBe(false);
  });

  it("publica: categoria pela árvore, variação principal obrigatória, fotos convertidas pela Shein, preço e estoque", async () => {
    const f = sheinFalsa();
    await conectar(f);
    const campo = (await prisma.campoExtra.findFirst({ where: { entidade: "PRODUTO", nome: { equals: "marca", mode: "insensitive" } } })) ?? (await prisma.campoExtra.create({ data: { entidade: "PRODUTO", nome: "Marca" } }));
    await prisma.produto.update({ where: { id: prod }, data: { pesoBruto: 0.3, altura: 20, largura: 12, comprimento: 12, gtin: "7891234567895", camposExtras: { [campo.id]: "MXTECH 3D" } } });
    await prisma.anexo.create({ data: { entidade: "FOTO_PRODUTO", entidadeId: prod, nome: "vaso.jpg", tipo: "image/jpeg", tamanho: 3, dados: Buffer.from([1, 2, 3]) } });

    const cats = await anuncios.sugerirCategorias("SHEIN", "Vaso geométrico impresso 3D", { transporte: f.transporte });
    expect(cats[0]).toEqual({ id: "1234:55", nome: "Casa > Vasos decorativos" });
    const attrs = await anuncios.atributosCategoria("SHEIN", "1234:55", { transporte: f.transporte });
    expect(attrs.map((a) => [a.id, a.obrigatorio])).toEqual([["v:27", true], ["p:160", true], ["t:161", false]]);
    await expect(anuncios.publicarProduto("SHEIN", { produtoId: prod, titulo: "Vaso geométrico 3D", categoriaId: "1234:55", preco: 49.9, quantidade: 5, descricao: "Vaso", atributos: { "p:160": "900" } }, { transporte: f.transporte })).rejects.toThrow(/Cor/);
    const a = await anuncios.publicarProduto("SHEIN", { produtoId: prod, titulo: "Vaso geométrico 3D", categoriaId: "1234:55", preco: 49.9, quantidade: 5, descricao: "Vaso <b>lindo</b>", atributos: { "v:27": "branco", "p:160": "900", "t:161": "feito sob encomenda" } }, { transporte: f.transporte });
    expect(a).toMatchObject({ anuncioId: "SKU-NOVO", produtoId: prod });
    const b = f.publicados.at(-1) as { brand_code: string; category_id: number; product_type_id: number; product_attribute_list: unknown[]; multi_language_desc_list: { name: string }[]; skc_list: { supplier_code: string; sale_attribute: unknown; image_info: { image_info_list: { image_type: number; image_url: string }[] }; sku_list: Record<string, unknown>[] }[] };
    expect(b).toMatchObject({ brand_code: "BR9", category_id: 1234, product_type_id: 55, product_attribute_list: [{ attribute_id: 160, attribute_value_id: 900 }, { attribute_id: 161, attribute_extra_value: "feito sob encomenda" }] });
    expect(b.multi_language_desc_list[0].name).toBe("Vaso lindo");
    expect(b.skc_list[0]).toMatchObject({ supplier_code: "3D-VASO", sale_attribute: { attribute_id: 27, attribute_value_id: 101 } });
    expect(b.skc_list[0].image_info.image_info_list[0]).toMatchObject({ image_type: 1, image_url: "https://img.ltwebstatic.com/1.jpg" });
    expect(b.skc_list[0].sku_list[0]).toMatchObject({ supplier_sku: "3D-VASO", weight: 300, price_info_list: [{ base_price: 49.9, currency: "BRL", sub_site: "shein-br" }], stock_info_list: [{ inventory_num: 5 }], supplier_barcode: { barcode: "7891234567895", barcode_type: "EAN" } });
    expect(f.fotos[0]).toMatch(/^https:\/\/erp\.exemplo\.com\.br\/api\/marketplaces\/foto\//);
  });

  it("pós-venda: reembolso aceito propõe a devolução da venda", async () => {
    const f = sheinFalsa();
    await conectar(f);
    f.pedidos.set("GSO3", pedido("GSO3"));
    await motor.sincronizar("SHEIN", { transporte: f.transporte, agora: new Date("2026-12-06T12:00:00Z") });
    f.posVenda.push({ aftersalesOrderNo: "AS1", aftersalesOrderSubStatus: 1, aftersalesResolutionPlan: 1, orderNo: "GSO3", requestTime: "2026-12-08 10:00:00", updateTime: "2026-12-08 10:00:00", goodsList: [{ aftersalesReasonList: [{ reason: "Damaged" }], goodsSettlePrice: 39.9 }] });
    expect(await atend.sincronizarAtendimento("SHEIN", { transporte: f.transporte, agora: new Date("2026-12-09T12:00:00Z") })).toMatchObject({ devolucoes: 1, erros: [] });
    const d = await prisma.reclamacaoMarketplace.findFirstOrThrow({ where: { canal: "SHEIN", externoId: "AS1" } });
    expect(d).toMatchObject({ pedidoExterno: "GSO3", status: "opened", motivo: "Damaged", beneficiado: null, etapa: "shein_1" });
    f.posVenda[0].aftersalesOrderSubStatus = 9;
    await atend.sincronizarAtendimento("SHEIN", { transporte: f.transporte, agora: new Date("2026-12-10T12:00:00Z") });
    expect((await prisma.reclamacaoMarketplace.findUniqueOrThrow({ where: { id: d.id } })).beneficiado).toBe("complainant");
    expect(await atend.previaDevolucao(d.id)).toMatchObject({ pode: true, modo: "CANCELAR" });
  });
});
