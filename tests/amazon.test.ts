import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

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
  return { pedidos, grupos, listagens, patches, chamadas, transporte };
}

let prod = "";
const iso = (d: Date) => d.toISOString().slice(0, 10);

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "PedidoMarketplace","AnuncioMarketplace","PromocaoMarketplace","IntegracaoMarketplace","Lancamento","VendaItem","Venda","Reserva","MovimentoEstoque","Saldo","Produto","Local","Deposito","Pessoa","Sequencia" CASCADE`);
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
