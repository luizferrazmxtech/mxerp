import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { gzipSync } from "node:zlib";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;
process.env.CHAVE_SEGREDOS ??= "chave-de-teste-da-amazon-1234567";

const { prisma } = await import("@/lib/db");
const est = await import("@/lib/estoque/estoque");
const motor = await import("@/lib/marketplaces/motor/motor");
const anuncios = await import("@/lib/marketplaces/motor/anuncios");
const extras = await import("@/lib/marketplaces/motor/extras");
const amz = await import("@/lib/marketplaces/amazon/amazon");
type PedidoAmazon = import("@/lib/marketplaces/amazon/amazon").PedidoAmazon;
type ListagemAmazon = import("@/lib/marketplaces/amazon/amazon").ListagemAmazon;

const CLIENT_ID = "amzn1.application-oa2-client.abc";
const SECRET = "segredo-lwa";
const SELLER = "A1VENDEDOR";
const TOKEN = "Atzr|token-de-atualizacao";

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

type Evento = { AmazonOrderId: string; ShipmentItemList: { ItemChargeList: { ChargeType: string; ChargeAmount: { CurrencyAmount: number } }[]; ItemFeeList: { FeeType: string; FeeAmount: { CurrencyAmount: number } }[] }[] };

/** SP-API de mentira: confere o token LWA e responde como a Amazon. */
function amazonFalsa() {
  const pedidos = new Map<string, PedidoAmazon>();
  const grupos: { id: string; transferido: string | null; eventos: Evento[] }[] = [];
  const listagens = new Map<string, ListagemAmazon>();
  const patches: { sku: string; corpo: { productType: string; patches: { op: string; path: string; value: unknown[] }[] } }[] = [];
  const chamadas: string[] = [];
  const puts: { sku: string; corpo: { productType: string; requirements: string; attributes: Record<string, unknown> } }[] = [];
  const catalogo = new Map<string, { asin: string; productType: string }>();
  const relatorios: { reportId: string; reportType: string; processingStatus: string; createdTime: string; dataStartTime: string; reportDocumentId?: string; conteudo?: string; opcoes?: unknown }[] = [];
  let tokens = 0;
  const transporte = async (metodo: string, url: string, h: Record<string, string>, corpo: string | FormData | null) => {
    const u = new globalThis.URL(url);
    const q = u.searchParams;
    chamadas.push(`${metodo} ${u.pathname}`);
    const resp = (j: unknown, status = 200) => ({ status, corpo: JSON.stringify(j) });
    if (u.host === "api.amazon.com") {
      const b = new URLSearchParams(String(corpo));
      if (b.get("client_id") !== CLIENT_ID || b.get("client_secret") !== SECRET) return resp({ error: "invalid_client", error_description: "Client authentication failed" }, 401);
      if (b.get("grant_type") !== "refresh_token" || b.get("refresh_token") !== TOKEN) return resp({ error: "invalid_grant", error_description: "The request has an invalid grant parameter" }, 400);
      tokens++;
      return resp({ access_token: `Atza|acc-${tokens}`, token_type: "bearer", expires_in: 3600 });
    }
    if (u.host === "relatorios.s3.amazonaws.com") {
      if (h["x-mxerp-binario"] !== "1") return { status: 400, corpo: "binário" };
      const r = relatorios.find((x) => x.reportDocumentId === u.pathname.slice(1))!;
      return { status: 200, corpo: gzipSync(Buffer.from(r.conteudo!, "utf8")).toString("base64") };
    }
    if (u.host === "definicoes.s3.amazonaws.com") return resp({ required: ["item_name", "brand", "material", "color", "purchasable_offer"], properties: {
      item_name: { title: "Nome" }, brand: { title: "Marca" }, purchasable_offer: { title: "Oferta" }, product_description: { title: "Descrição" }, main_product_image_locator: { title: "Imagem" },
      other_product_image_locator_1: { title: "Imagem 2" }, item_package_weight: { title: "Peso" }, supplier_declared_has_product_identifier_exemption: { title: "Isento" }, condition_type: { title: "Condição" },
      fulfillment_availability: { title: "Estoque" }, country_of_origin: { title: "Origem" },
      material: { title: "Material", items: { properties: { value: { type: "string" }, language_tag: {}, marketplace_id: {} } } },
      color: { title: "Cor", items: { required: ["value", "standardized_values"], properties: { value: { type: "string", enum: ["white", "black"], enumNames: ["Branco", "Preto"] }, standardized_values: { enum: ["white"] }, marketplace_id: {} } } },
    } });
    if (!h["x-amz-access-token"]?.startsWith("Atza|")) return resp({ errors: [{ code: "Unauthorized", message: "Access to requested resource is denied." }] }, 403);
    if (u.pathname === "/sellers/v1/marketplaceParticipations") return resp({ payload: [{ marketplace: { id: "A2Q3Y263D00KWC", countryCode: "BR" }, participation: { isParticipating: true }, storeName: "MXTECH 3D" }] });
    if (u.pathname === "/orders/2026-01-01/orders") {
      if (q.get("marketplaceIds") !== "A2Q3Y263D00KWC" || !q.get("lastUpdatedAfter")) return resp({ errors: [{ code: "InvalidInput", message: "bad" }] }, 400);
      return resp({ orders: [...pedidos.values()] });
    }
    const mp = u.pathname.match(/^\/orders\/2026-01-01\/orders\/(.+)$/);
    if (mp) { const p = pedidos.get(decodeURIComponent(mp[1])); return p ? resp({ order: p }) : resp({ errors: [{ code: "NotFound", message: "x" }] }, 404); }
    if (u.pathname === "/finances/v0/financialEventGroups") {
      return resp({ payload: { FinancialEventGroupList: grupos.map((g) => ({ FinancialEventGroupId: g.id, ProcessingStatus: g.transferido ? "Closed" : "Open", FundTransferDate: g.transferido ?? undefined })) } });
    }
    const mg = u.pathname.match(/^\/finances\/v0\/financialEventGroups\/([^/]+)\/financialEvents$/);
    if (mg) return resp({ payload: { FinancialEvents: { ShipmentEventList: grupos.find((g) => g.id === mg[1])?.eventos ?? [] } } });
    if (u.pathname === "/reports/2021-06-30/reports" && metodo === "GET") return resp({ reports: relatorios.filter((r) => r.reportType === q.get("reportTypes")).map((r) => ({ reportId: r.reportId, reportType: r.reportType, processingStatus: r.processingStatus, createdTime: r.createdTime, dataStartTime: r.dataStartTime, reportDocumentId: r.reportDocumentId })) });
    if (u.pathname === "/reports/2021-06-30/reports" && metodo === "POST") {
      const b = JSON.parse(String(corpo));
      relatorios.push({ reportId: `R${relatorios.length + 1}`, reportType: b.reportType, processingStatus: "IN_QUEUE", createdTime: new Date().toISOString(), dataStartTime: b.dataStartTime, opcoes: b.reportOptions });
      return resp({ reportId: `R${relatorios.length}` }, 202);
    }
    const md = u.pathname.match(/^\/reports\/2021-06-30\/documents\/(.+)$/);
    if (md) return resp({ reportDocumentId: md[1], url: `https://relatorios.s3.amazonaws.com/${md[1]}`, compressionAlgorithm: "GZIP" });
    if (u.pathname === "/definitions/2020-09-01/productTypes") return resp({ productTypes: [{ name: "HOME_DECOR", displayName: "Decoração" }] });
    if (u.pathname === "/definitions/2020-09-01/productTypes/HOME_DECOR") return resp({ productType: "HOME_DECOR", schema: { link: { resource: "https://definicoes.s3.amazonaws.com/HOME_DECOR.json", verb: "GET" } } });
    if (u.pathname === "/catalog/2022-04-01/items") { const x = catalogo.get(q.get("identifiers") ?? ""); return resp({ items: x ? [{ asin: x.asin, productTypes: [{ marketplaceId: "A2Q3Y263D00KWC", productType: x.productType }] }] : [] }); }
    if (metodo === "PUT" && u.pathname.startsWith(`/listings/2021-08-01/items/${SELLER}/`)) {
      const sku = decodeURIComponent(u.pathname.split("/").pop()!);
      const b = JSON.parse(String(corpo));
      puts.push({ sku, corpo: b });
      return resp({ sku, status: "ACCEPTED", submissionId: "s2", issues: [] });
    }
    if (u.pathname === `/listings/2021-08-01/items/${SELLER}` && metodo === "GET") return resp({ items: [...listagens.values()], pagination: {} });
    const ml = u.pathname.match(new RegExp(`^/listings/2021-08-01/items/${SELLER}/(.+)$`));
    if (ml) {
      const sku = decodeURIComponent(ml[1]);
      const l = listagens.get(sku);
      if (!l) return resp({ errors: [{ code: "NOT_FOUND", message: "sku" }] }, 404);
      if (metodo === "GET") return resp(l);
      const b = JSON.parse(String(corpo));
      patches.push({ sku, corpo: b });
      for (const p of b.patches) {
        if (p.path === "/attributes/purchasable_offer") l.attributes = { ...l.attributes, purchasable_offer: p.op === "delete" ? undefined : p.value };
        if (p.path === "/attributes/fulfillment_availability") l.fulfillmentAvailability = [{ fulfillmentChannelCode: "DEFAULT", quantity: p.value[0].quantity }];
      }
      return resp({ sku, status: "ACCEPTED", submissionId: "s1", issues: [] });
    }
    return resp({ errors: [{ code: "NotFound", message: u.pathname }] }, 404);
  };
  return { pedidos, grupos, listagens, patches, puts, catalogo, relatorios, chamadas, transporte };
}

let prod = "";
const iso = (d: Date) => d.toISOString().slice(0, 10);

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "PedidoMarketplace","AnuncioMarketplace","AnuncioMetrica","ReclamacaoMarketplace","PromocaoMarketplace","IntegracaoMarketplace","Anexo","Lancamento","VendaItem","Venda","Reserva","MovimentoEstoque","Saldo","Produto","Local","Deposito","Pessoa","Sequencia" CASCADE`);
  await prisma.situacaoVendaConfig.updateMany({ data: { bloqueados: [], permiteEdicao: true } });
  const dep = await prisma.deposito.create({ data: { nome: "Loja" } });
  const loc = (await prisma.local.create({ data: { depositoId: dep.id, codigo: "A-01" } })).id;
  prod = (await prisma.produto.create({ data: { codigo: "3D-VASO", nome: "Vaso impresso 3D", precoVenda: 39.9, custo: 8, localPadraoId: loc } })).id;
  await prisma.$transaction((tx) => est.entrada(tx, { produtoId: prod, localId: loc, quantidade: 10, origemTipo: "IMPLANTACAO" }));
  await motor.salvarConfig("AMAZON", {
    ativo: true, clientId: CLIENT_ID, segredo: SECRET, extra: SELLER, redirectUri: "", empresaId: "", contaBancariaId: "", situacaoVendaId: "", formaPagamentoId: "", canalVenda: "",
    importarDesde: "2026-12-01", cancelarAuto: true, sincronizarAuto: true, diasLiberacao: "21",
  });
});

const conectar = (f: ReturnType<typeof amazonFalsa>) => motor.conectar("AMAZON", `  ${TOKEN} `, { transporte: f.transporte });

const pedido = (id: string, m: Partial<PedidoAmazon> & { status?: string } = {}): PedidoAmazon => ({
  orderId: id, createdTime: "2026-12-05T13:00:00Z", lastUpdatedTime: "2026-12-05T13:05:00Z", salesChannel: { marketplaceId: "A2Q3Y263D00KWC" },
  buyer: { buyerEmail: "abc123@marketplace.amazon.com.br", buyerName: "Joana Lima" }, recipient: { deliveryAddress: { name: "Joana Lima" } },
  proceeds: { grandTotal: { amount: "79.80", currencyCode: "BRL" } }, fulfillment: { fulfillmentStatus: m.status ?? "UNSHIPPED", fulfilledBy: "MERCHANT" },
  orderItems: [{ orderItemId: "i1", quantityOrdered: 2, product: { asin: "B0VASO", sellerSku: "3D-VASO", title: "Vaso geométrico 3D" }, proceeds: { breakdowns: [{ type: "ITEM", subtotal: { amount: "89.80" } }, { type: "DISCOUNT", subtotal: { amount: "-10.00" } }] } }],
  ...m,
});

const listagem = (sku: string, preco = 39.9): ListagemAmazon => ({
  sku, summaries: [{ marketplaceId: "A2Q3Y263D00KWC", asin: "B0VASO", productType: "HOME_BED_AND_BATH", status: ["BUYABLE", "DISCOVERABLE"], itemName: "Vaso geométrico 3D", mainImage: { link: "https://m.media-amazon.com/x.jpg" } }],
  attributes: { purchasable_offer: [{ marketplace_id: "A2Q3Y263D00KWC", currency: "BRL", audience: "ALL", our_price: [{ schedule: [{ value_with_tax: preco }] }] }] },
  offers: [{ marketplaceId: "A2Q3Y263D00KWC", price: { amount: preco, currencyCode: "BRL" } }], fulfillmentAvailability: [{ fulfillmentChannelCode: "DEFAULT", quantity: 3 }],
});

describe("conexão com a Amazon", () => {
  it("aceita o token de Autorizar app, troca no LWA, guarda cifrado e confere a loja do Brasil", async () => {
    const f = amazonFalsa();
    await expect(motor.conectar("AMAZON", "https://x/?code=abc", { transporte: f.transporte })).rejects.toThrow(/Atzr/);
    expect(await conectar(f)).toEqual({ contaId: SELLER, contaNome: "MXTECH 3D" });
    const r = await prisma.integracaoMarketplace.findUniqueOrThrow({ where: { id: "AMAZON" } });
    expect(r.refreshTokenCifrado).toMatch(/^v1:/);
    expect(r.refreshTokenCifrado).not.toContain("Atzr");
    expect(r.redirectUri).toBe("");
  });

  it("renova o token vencido antes de chamar a API", async () => {
    const f = amazonFalsa();
    await conectar(f);
    await prisma.integracaoMarketplace.update({ where: { id: "AMAZON" }, data: { tokenExpiraEm: new Date(Date.now() - 1000) } });
    f.chamadas.length = 0;
    await motor.sincronizar("AMAZON", { transporte: f.transporte });
    expect(f.chamadas[0]).toBe("POST /auth/o2/token");
  });
});

describe("pedidos da Amazon", () => {
  it("pedido pago vira venda com o desconto; repasse do grupo transferido baixa a conta e lança a tarifa", async () => {
    const f = amazonFalsa();
    await conectar(f);
    f.pedidos.set("701-0001", pedido("701-0001"));
    expect(await motor.sincronizar("AMAZON", { transporte: f.transporte, agora: new Date("2026-12-06T12:00:00Z") })).toMatchObject({ pedidos: 1, vendas: 1, baixas: 0, erros: [] });
    const p = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { canal_externoId: { canal: "AMAZON", externoId: "701-0001" } } });
    expect(p.etapa).toBe("AGUARDANDO_LIBERACAO");
    const v = await prisma.venda.findUniqueOrThrow({ where: { id: p.vendaId! }, include: { cliente: true, itens: true } });
    expect(v.canal).toBe("Amazon");
    expect(Number(v.total)).toBe(79.8);
    expect(Number(v.itens[0].valorUnit)).toBe(39.9);
    expect(v.cliente?.nome).toBe("Joana Lima");
    expect(await prisma.$transaction((tx) => est.resumoProduto(tx, prod))).toMatchObject({ fisico: 8 });
    const [l] = await prisma.lancamento.findMany({ where: { origemTipo: "VENDA", origemId: v.id } });
    expect(iso(l.vencimento)).toBe("2026-12-26");

    // grupo ainda aberto: nada
    f.grupos.push({ id: "G1", transferido: null, eventos: [{ AmazonOrderId: "701-0001", ShipmentItemList: [{ ItemChargeList: [{ ChargeType: "Principal", ChargeAmount: { CurrencyAmount: 79.8 } }], ItemFeeList: [{ FeeType: "Commission", FeeAmount: { CurrencyAmount: -9.58 } }, { FeeType: "ShippingChargeback", FeeAmount: { CurrencyAmount: -12.9 } }] }] }] });
    expect(await motor.sincronizar("AMAZON", { transporte: f.transporte, agora: new Date("2026-12-10T12:00:00Z") })).toMatchObject({ baixas: 0 });

    // transferido para o banco
    f.grupos[0].transferido = "2026-12-19T15:00:00Z";
    expect(await motor.sincronizar("AMAZON", { transporte: f.transporte, agora: new Date("2026-12-20T12:00:00Z") })).toMatchObject({ baixas: 1, erros: [] });
    const pago = await prisma.lancamento.findUniqueOrThrow({ where: { id: l.id }, include: { contaBancaria: true } });
    expect(iso(pago.pagoEm!)).toBe("2026-12-19");
    expect(pago.contaBancaria?.nome).toBe("Amazon");
    const tarifa = await prisma.lancamento.findFirstOrThrow({ where: { tipo: "PAGAR" } });
    expect(Number(tarifa.valor)).toBe(22.48);
    expect(tarifa.observacao).toMatch(/comissão.*frete/);
    const { whereVendas } = await import("@/lib/vendas/pedidos");
    expect(await prisma.venda.count({ where: await whereVendas("PEDIDO", { origem: "amazon", periodo: "todos" }) })).toBe(1);

    expect(await motor.sincronizar("AMAZON", { transporte: f.transporte, agora: new Date("2026-12-21T12:00:00Z") })).toMatchObject({ baixas: 0 });
    expect(await prisma.lancamento.count({ where: { tipo: "PAGAR" } })).toBe(1);
  });

  it("pendente não vira venda; cancelado cancela a venda", async () => {
    const f = amazonFalsa();
    await conectar(f);
    f.pedidos.set("A1", pedido("A1"));
    f.pedidos.set("A2", pedido("A2", { status: "PENDING" }));
    await motor.sincronizar("AMAZON", { transporte: f.transporte, agora: new Date("2026-12-06T12:00:00Z") });
    expect(Object.fromEntries((await prisma.pedidoMarketplace.findMany()).map((p) => [p.externoId, p.etapa]))).toEqual({ A1: "AGUARDANDO_LIBERACAO", A2: "AGUARDANDO_PAGAMENTO" });
    f.pedidos.set("A1", pedido("A1", { status: "CANCELLED" }));
    expect(await motor.sincronizar("AMAZON", { transporte: f.transporte, agora: new Date("2026-12-07T12:00:00Z") })).toMatchObject({ cancelados: 1 });
    expect((await prisma.venda.findFirstOrThrow()).situacao).toBe("CANCELADA");
    expect(await prisma.$transaction((tx) => est.resumoProduto(tx, prod))).toMatchObject({ fisico: 10 });
  });
});

describe("anúncios da Amazon", () => {
  it("importa pelo SKU e liga ao produto; preço, estoque, pausa e promoção vão por PATCH com o tipo de produto", async () => {
    const f = amazonFalsa();
    await conectar(f);
    f.listagens.set("3D-VASO", listagem("3D-VASO"));
    await anuncios.importarAnuncios("AMAZON", { transporte: f.transporte });
    const a = await prisma.anuncioMarketplace.findFirstOrThrow({ where: { canal: "AMAZON" } });
    expect(a).toMatchObject({ anuncioId: "3D-VASO", produtoId: prod, status: "active", permalink: "https://www.amazon.com.br/dp/B0VASO" });
    expect(Number(a.preco)).toBe(39.9);

    await anuncios.alterarAnuncio(a.id, { preco: 44.9 }, { transporte: f.transporte });
    expect(f.patches.at(-1)!.corpo.productType).toBe("HOME_BED_AND_BATH");
    expect(f.listagens.get("3D-VASO")!.attributes!.purchasable_offer![0].our_price![0].schedule![0].value_with_tax).toBe(44.9);

    await prisma.integracaoMarketplace.update({ where: { id: "AMAZON" }, data: { sincronizarEstoque: true } });
    expect(await anuncios.sincronizarEstoque("AMAZON", { transporte: f.transporte })).toMatchObject({ enviados: 1, erros: [] });
    expect(f.listagens.get("3D-VASO")!.fulfillmentAvailability![0].quantity).toBe(10);

    await anuncios.alterarAnuncio(a.id, { status: "paused" }, { transporte: f.transporte });
    expect(f.listagens.get("3D-VASO")!.attributes!.purchasable_offer).toBeUndefined();
    expect(amz.statusAnuncioAmazon({ ...f.listagens.get("3D-VASO")!, offers: [] })).toBe("paused");
    await anuncios.alterarAnuncio(a.id, { status: "active" }, { transporte: f.transporte });
    expect(f.listagens.get("3D-VASO")!.attributes!.purchasable_offer![0].our_price![0].schedule![0].value_with_tax).toBe(44.9);

    const r = await extras.criarPromocao({ anuncioRefId: a.id, preco: 35, inicio: new Date("2026-12-10T03:00:00Z"), fim: new Date("2026-12-20T02:59:00Z") }, { transporte: f.transporte });
    expect(r.promocaoId).toBe("PRECO-3D-VASO");
    const oferta = f.listagens.get("3D-VASO")!.attributes!.purchasable_offer![0];
    expect(oferta.discounted_price![0].schedule![0]).toMatchObject({ value_with_tax: 35, end_at: "2026-12-20T02:59:00.000Z" });
    expect(oferta.our_price![0].schedule![0].value_with_tax).toBe(44.9);
  });
});

describe("publicar na Amazon", () => {
  const prepararProduto = async (gtin: string | null) => {
    const campo = (await prisma.campoExtra.findFirst({ where: { entidade: "PRODUTO", nome: { equals: "marca", mode: "insensitive" } } })) ?? (await prisma.campoExtra.create({ data: { entidade: "PRODUTO", nome: "Marca" } }));
    await prisma.produto.update({ where: { id: prod }, data: { pesoBruto: 0.3, altura: 20, largura: 12, comprimento: 12, gtin, camposExtras: { [campo.id]: "MXTECH 3D" } } });
    await prisma.anexo.create({ data: { entidade: "FOTO_PRODUTO", entidadeId: prod, nome: "a.jpg", tipo: "image/jpeg", tamanho: 1, dados: Buffer.from([1]) } });
    await prisma.anexo.create({ data: { entidade: "FOTO_PRODUTO", entidadeId: prod, nome: "b.jpg", tipo: "image/jpeg", tamanho: 1, dados: Buffer.from([2]), ordem: 1 } });
  };

  it("produto próprio sem EAN: tipo de produto, campos obrigatórios que faltam e anúncio completo com isenção de GTIN e fotos por link", async () => {
    process.env.URL_PUBLICA = "https://erp.exemplo.com.br";
    const f = amazonFalsa();
    await conectar(f);
    await prepararProduto(null);
    expect(await anuncios.sugerirCategorias("AMAZON", "Vaso decorativo 3D", { transporte: f.transporte })).toEqual([{ id: "HOME_DECOR", nome: "Decoração (HOME_DECOR)" }]);
    const attrs = await anuncios.atributosCategoria("AMAZON", "HOME_DECOR", { transporte: f.transporte });
    expect(attrs.map((a) => a.id)).toEqual(["material", "color"]);
    expect(attrs[1].valores.map((v) => v.nome)).toEqual(["Branco", "Preto"]);

    await anuncios.publicarProduto("AMAZON", { produtoId: prod, titulo: "Vaso decorativo 3D", categoriaId: "HOME_DECOR", preco: 59.9, quantidade: 4, descricao: "Vaso", atributos: { material: "PLA", color: "branco" } }, { transporte: f.transporte });
    const { corpo } = f.puts[0];
    expect(corpo).toMatchObject({ productType: "HOME_DECOR", requirements: "LISTING" });
    const at = corpo.attributes as Record<string, { value?: unknown; media_location?: string; standardized_values?: string; language_tag?: string }[]>;
    expect(at.supplier_declared_has_product_identifier_exemption[0].value).toBe(true);
    expect(at.brand[0].value).toBe("MXTECH 3D");
    expect(at.material[0]).toMatchObject({ value: "PLA", language_tag: "pt_BR" });
    expect(at.color[0]).toMatchObject({ value: "white", standardized_values: "white" });
    expect(at.main_product_image_locator[0].media_location).toMatch(/^https:\/\/erp\.exemplo\.com\.br\/api\/marketplaces\/foto\/.+\.jpg$/);
    expect(at.other_product_image_locator_1).toBeDefined();
    expect(at.manufacturer).toBeUndefined(); // o tipo de produto não conhece: não vai
    expect(await prisma.anuncioMarketplace.findFirstOrThrow({ where: { canal: "AMAZON" } })).toMatchObject({ anuncioId: "3D-VASO", produtoId: prod });
    delete process.env.URL_PUBLICA;
  });

  it("EAN que já existe na Amazon: cria só a oferta no ASIN do catálogo", async () => {
    const f = amazonFalsa();
    await conectar(f);
    await prepararProduto("7891234567895");
    f.catalogo.set("7891234567895", { asin: "B0EXISTE", productType: "HOME" });
    await anuncios.publicarProduto("AMAZON", { produtoId: prod, titulo: "Vaso", categoriaId: "HOME_DECOR", preco: 59.9, quantidade: 4, descricao: "Vaso", atributos: { material: "PLA", color: "Branco" } }, { transporte: f.transporte });
    expect(f.puts[0].corpo).toMatchObject({ productType: "HOME", requirements: "LISTING_OFFER_ONLY", attributes: { merchant_suggested_asin: [{ value: "B0EXISTE" }], fulfillment_availability: [{ quantity: 4 }] } });
  });
});

describe("relatórios da Amazon", () => {
  it("devoluções: pede o relatório numa rodada e lê o pronto na seguinte", async () => {
    const f = amazonFalsa();
    await conectar(f);
    const at = await import("@/lib/marketplaces/motor/atendimento");
    await at.sincronizarAtendimento("AMAZON", { transporte: f.transporte });
    expect(f.relatorios.map((r) => r.reportType)).toEqual(["GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE"]);
    expect(await prisma.reclamacaoMarketplace.count()).toBe(0);
    Object.assign(f.relatorios[0], { processingStatus: "DONE", reportDocumentId: "doc-dev", conteudo: "Order ID\tOrder date\tReturn request date\tReturn request status\tAmazon RMA ID\tMerchant SKU\tItem Name\tReturn quantity\tReturn Reason\tRefunded Amount\n701-0001\t2026-12-05\t2026-12-12\tApproved\tRMA1\t3D-VASO\tVaso\t1\tDefeituoso\t39.90\n" });
    await at.sincronizarAtendimento("AMAZON", { transporte: f.transporte });
    const d = await prisma.reclamacaoMarketplace.findFirstOrThrow({ where: { canal: "AMAZON" } });
    expect(d).toMatchObject({ externoId: "RMA1", pedidoExterno: "701-0001", status: "opened", motivo: "Defeituoso", beneficiado: "complainant" });
    expect(f.relatorios).toHaveLength(1); // o pronto é de hoje: não pede outro
  });

  it("visitas: relatório de tráfego por SKU do dia vira a métrica do anúncio; sem o papel segue sem erro", async () => {
    const f = amazonFalsa();
    await conectar(f);
    f.listagens.set("3D-VASO", listagem("3D-VASO"));
    await anuncios.analisarAnuncios("AMAZON", { transporte: f.transporte });
    const pedido = f.relatorios.find((r) => r.reportType === "GET_SALES_AND_TRAFFIC_REPORT")!;
    expect(pedido.opcoes).toEqual({ dateGranularity: "DAY", asinGranularity: "SKU" });
    Object.assign(pedido, { processingStatus: "DONE", reportDocumentId: "doc-traf", conteudo: JSON.stringify({ salesAndTrafficByAsin: [{ parentAsin: "B0VASO", childAsin: "B0VASO", sku: "3D-VASO", trafficByAsin: { pageViews: 37, sessions: 30 } }] }) });
    await anuncios.analisarAnuncios("AMAZON", { transporte: f.transporte });
    const a = await prisma.anuncioMarketplace.findFirstOrThrow({ where: { canal: "AMAZON" } });
    const m = await prisma.anuncioMetrica.findFirstOrThrow({ where: { anuncioRefId: a.id, visitas: { gt: 0 } } });
    expect(m.visitas).toBe(37);
    expect(m.dia.toISOString().slice(0, 10)).toBe(pedido.dataStartTime.slice(0, 10));
  });
});
