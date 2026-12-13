import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { createHmac } from "node:crypto";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;
process.env.CHAVE_SEGREDOS ??= "chave-de-teste-da-shopee-1234567";

const { prisma } = await import("@/lib/db");
const est = await import("@/lib/estoque/estoque");
const sp = await import("@/lib/marketplaces/shopee");
const tipos = await import("@/lib/marketplaces/tiposShopee");
type PedidoShopee = import("@/lib/marketplaces/shopee").PedidoShopee;
type RepasseShopee = import("@/lib/marketplaces/shopee").RepasseShopee;

const KEY = "chave-do-app-shopee";
const PARTNER = "2001234";

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

/** Shopee de mentira: confere a assinatura de cada chamada e responde como a API v2. */
function shopeeFalsa() {
  const pedidos = new Map<string, PedidoShopee>();
  const repasses: RepasseShopee[] = [];
  const chamadas: string[] = [];
  let tokens = 0;
  const transporte = async (metodo: string, url: string, _h: Record<string, string>, corpo: string | FormData | null) => {
    const u = new globalThis.URL(url);
    const q = u.searchParams;
    chamadas.push(`${metodo} ${u.pathname}`);
    const resp = (response: unknown) => ({ status: 200, corpo: JSON.stringify({ error: "", message: "", response }) });
    const token = q.get("access_token") ?? "", shop = q.get("shop_id") ?? "";
    const esperado = createHmac("sha256", KEY).update(`${PARTNER}${u.pathname}${q.get("timestamp")}${token}${shop}`).digest("hex");
    if (q.get("sign") !== esperado) return { status: 403, corpo: JSON.stringify({ error: "error_sign", message: "Wrong sign" }) };
    const b = typeof corpo === "string" && corpo ? JSON.parse(corpo) : {};
    if (u.pathname === "/api/v2/auth/token/get") {
      if (b.code !== "codigo-bom") return { status: 403, corpo: JSON.stringify({ error: "error_auth", message: "Invalid code" }) };
      tokens++;
      return { status: 200, corpo: JSON.stringify({ access_token: `acc-${tokens}`, refresh_token: `ref-${tokens}`, expire_in: 14400 }) };
    }
    if (u.pathname === "/api/v2/auth/access_token/get") {
      tokens++;
      return { status: 200, corpo: JSON.stringify({ access_token: `acc-${tokens}`, refresh_token: `ref-${tokens}`, expire_in: 14400 }) };
    }
    if (!token.startsWith("acc-")) return { status: 403, corpo: JSON.stringify({ error: "invalid_access_token", message: "Invalid access_token" }) };
    if (u.pathname === "/api/v2/shop/get_shop_info") return { status: 200, corpo: JSON.stringify({ shop_name: "MXTECH 3D", error: "" }) };
    if (u.pathname === "/api/v2/order/get_order_list") return resp({ order_list: [...pedidos.keys()].map((order_sn) => ({ order_sn })), more: false });
    if (u.pathname === "/api/v2/order/get_order_detail") return resp({ order_list: (q.get("order_sn_list") ?? "").split(",").filter((s) => pedidos.has(s)).map((s) => pedidos.get(s)) });
    if (u.pathname === "/api/v2/payment/get_escrow_list") return resp({ escrow_list: repasses, more: false });
    if (u.pathname === "/api/v2/payment/get_escrow_detail") return resp({ order_income: { escrow_amount: 60.5, commission_fee: 9.5, service_fee: 0, seller_transaction_fee: 0 } });
    return { status: 404, corpo: JSON.stringify({ error: "not_found", message: u.pathname }) };
  };
  return { pedidos, repasses, chamadas, transporte };
}

let prod = "";
const iso = (d: Date) => d.toISOString().slice(0, 10);
const seg = (s: string) => Math.floor(new Date(s).getTime() / 1000);

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "PedidoMarketplace","AnuncioMarketplace","IntegracaoMarketplace","Lancamento","VendaItem","Venda","Reserva","MovimentoEstoque","Saldo","Produto","Local","Deposito","Pessoa","Sequencia" CASCADE`);
  await prisma.situacaoVendaConfig.updateMany({ data: { bloqueados: [], permiteEdicao: true } });
  const dep = await prisma.deposito.create({ data: { nome: "Loja" } });
  const loc = (await prisma.local.create({ data: { depositoId: dep.id, codigo: "A-01" } })).id;
  prod = (await prisma.produto.create({ data: { codigo: "3D-VASO", nome: "Vaso impresso 3D", precoVenda: 39.9, custo: 8, localPadraoId: loc } })).id;
  await prisma.$transaction((tx) => est.entrada(tx, { produtoId: prod, localId: loc, quantidade: 10, origemTipo: "IMPLANTACAO" }));
  await sp.salvarConfigShopee({
    ativo: true, partnerId: PARTNER, partnerKey: KEY, redirectUri: "https://erp.mxtech.inf.br/api/shopee/callback", empresaId: "", contaBancariaId: "", situacaoVendaId: "",
    formaPagamentoId: "", canalVenda: "Shopee", importarDesde: "2026-12-01", cancelarAuto: true, sincronizarAuto: true, diasLiberacao: "10",
  });
});

async function conectar(f: ReturnType<typeof shopeeFalsa>) {
  const link = await sp.linkAutorizacaoShopee();
  const redirect = new globalThis.URL(new globalThis.URL(link).searchParams.get("redirect")!);
  const state = redirect.searchParams.get("state");
  return sp.conectarShopee(`https://erp.mxtech.inf.br/api/shopee/callback?state=${state}&code=codigo-bom&shop_id=987654`, { transporte: f.transporte });
}

const pedido = (sn: string, m: Partial<PedidoShopee> = {}): PedidoShopee => ({
  order_sn: sn, order_status: "READY_TO_SHIP", create_time: seg("2026-12-05T10:00:00-03:00"), pay_time: seg("2026-12-05T10:02:00-03:00"), total_amount: 79.8,
  buyer_user_id: 55, buyer_username: "joana3d", buyer_cpf_id: "52998224725", recipient_address: { name: "Joana Lima" },
  item_list: [{ item_id: 111, item_name: "Vaso geométrico 3D", item_sku: "3D-VASO", model_id: 0, model_quantity_purchased: 2, model_discounted_price: 39.9, model_original_price: 39.9 }],
  ...m,
});

describe("contas da Shopee", () => {
  it("tarifa por faixa de preço, metade do preço abaixo de R$ 8 e taxa extra por item", () => {
    expect(tipos.tarifaShopee(50)).toEqual({ pct: 20, fixa: 4.5, total: 14.5 });
    expect(tipos.tarifaShopee(150)).toEqual({ pct: 14, fixa: 20, total: 41 });
    expect(tipos.tarifaShopee(6)).toEqual({ pct: 20, fixa: 3, total: 4.2 });
    expect(tipos.tarifaShopee(50, tipos.FAIXAS_PADRAO, 3).fixa).toBe(7.5);
    expect(sp.lerFaixas("0; 20; 4,50\n80;14;16")).toEqual([{ de: 0, pct: 20, fixa: 4.5 }, { de: 80, pct: 14, fixa: 16 }]);
  });

  it("preço para a margem pedida chega na margem mesmo trocando de faixa", () => {
    const p = { custo: 30, impostoPct: 6, embalagem: 2, outrosPct: 0 };
    const r = tipos.precoParaMargemShopee(20, p)!;
    expect(r.custos.margemPct).toBeGreaterThanOrEqual(20);
    expect(tipos.custosShopee(r.preco - 0.5, p).margemPct).toBeLessThan(20.5);
    expect(tipos.custosShopee(100, p).tarifa).toBe(34);
  });

  it("assinatura igual à da documentação (partner_id + caminho + timestamp + token + shop_id)", () => {
    const s = sp.assinarShopee(KEY, PARTNER, "/api/v2/shop/get_shop_info", 1700000000, "tok", "42");
    expect(s).toBe(createHmac("sha256", KEY).update(`${PARTNER}/api/v2/shop/get_shop_info1700000000tok42`).digest("hex"));
  });
});

describe("conexão com a Shopee", () => {
  it("troca o código pelo token, guarda cifrado e lê o nome da loja; recusa código de outra tentativa", async () => {
    const f = shopeeFalsa();
    await sp.linkAutorizacaoShopee();
    await expect(sp.conectarShopee("https://x/cb?code=codigo-bom&shop_id=1&state=outro", { transporte: f.transporte })).rejects.toThrow(/antigo/);
    expect(() => sp.extrairCodigoShopee("https://x/cb?code=abc")).toThrow(/shop_id/);
    expect(await conectar(f)).toEqual({ shopId: "987654", shopNome: "MXTECH 3D" });
    const r = await prisma.integracaoMarketplace.findUniqueOrThrow({ where: { id: "SHOPEE" } });
    expect(r.accessTokenCifrado).toMatch(/^v1:/);
    expect(r.clientSecretCifrado).not.toContain(KEY);
    expect((await sp.configShopeeTela()).conectado).toBe(true);
  });

  it("renova o token vencido antes de chamar a API", async () => {
    const f = shopeeFalsa();
    await conectar(f);
    await prisma.integracaoMarketplace.update({ where: { id: "SHOPEE" }, data: { tokenExpiraEm: new Date(Date.now() - 1000) } });
    await sp.sincronizarShopee({ transporte: f.transporte });
    expect(f.chamadas).toContain("POST /api/v2/auth/access_token/get");
    expect((await prisma.integracaoMarketplace.findUniqueOrThrow({ where: { id: "SHOPEE" } })).tokenExpiraEm!.getTime()).toBeGreaterThan(Date.now());
  });
});

describe("pedidos da Shopee", () => {
  it("pedido pago vira venda; no repasse baixa a conta e lança a tarifa; rodar de novo não duplica", async () => {
    const f = shopeeFalsa();
    await conectar(f);
    f.pedidos.set("261205ABC", pedido("261205ABC"));
    const agora = new Date("2026-12-06T12:00:00Z");
    expect(await sp.sincronizarShopee({ transporte: f.transporte, agora })).toMatchObject({ pedidos: 1, vendas: 1, baixas: 0, erros: [] });
    const p = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { canal_externoId: { canal: "SHOPEE", externoId: "261205ABC" } } });
    expect(p).toMatchObject({ etapa: "AGUARDANDO_LIBERACAO", compradorDocumento: "52998224725" });
    expect(Number(p.liquido)).toBe(60.5);
    const v = await prisma.venda.findUniqueOrThrow({ where: { id: p.vendaId! }, include: { cliente: true } });
    expect(v.canal).toBe("Shopee");
    expect(Number(v.total)).toBe(79.8);
    expect(v.cliente?.nome).toBe("Joana Lima");
    expect(await prisma.$transaction((tx) => est.resumoProduto(tx, prod))).toMatchObject({ fisico: 8 });
    const [l] = await prisma.lancamento.findMany({ where: { origemTipo: "VENDA", origemId: v.id }, include: { formaPagamento: true } });
    expect(iso(l.vencimento)).toBe("2026-12-15");
    expect(l.formaPagamento?.nome).toBe("Shopee");

    // de novo antes do repasse: nada muda
    expect(await sp.sincronizarShopee({ transporte: f.transporte, agora: new Date("2026-12-07T12:00:00Z") })).toMatchObject({ vendas: 0, baixas: 0 });
    expect(await prisma.venda.count()).toBe(1);

    // a Shopee repassa
    f.repasses.push({ order_sn: "261205ABC", payout_amount: 60.5, escrow_release_time: seg("2026-12-14T09:00:00-03:00") });
    expect(await sp.sincronizarShopee({ transporte: f.transporte, agora: new Date("2026-12-14T15:00:00Z") })).toMatchObject({ baixas: 1, erros: [] });
    const pago = await prisma.lancamento.findUniqueOrThrow({ where: { id: l.id }, include: { contaBancaria: true } });
    expect(iso(pago.pagoEm!)).toBe("2026-12-14");
    expect(pago.contaBancaria?.nome).toBe("Shopee");
    const tarifa = await prisma.lancamento.findFirstOrThrow({ where: { tipo: "PAGAR" }, include: { categoria: true } });
    expect(Number(tarifa.valor)).toBe(19.3);
    expect(tarifa.categoria.nome).toBe("Tarifas de marketplace");
    expect(tarifa.observacao).toContain("comissão");
    const hist = await prisma.vendaHistorico.findMany({ where: { vendaId: v.id, usuarioNome: "Shopee" }, orderBy: { createdAt: "asc" } });
    expect(hist.map((h) => h.descricao).join(" | ")).toMatch(/originada na Shopee.*repassou o pedido 261205ABC/);
    const { whereVendas } = await import("@/lib/vendas/pedidos");
    expect(await prisma.venda.count({ where: await whereVendas("PEDIDO", { origem: "shopee", periodo: "todos" }) })).toBe(1);
    expect(await prisma.venda.count({ where: await whereVendas("PEDIDO", { origem: "ml", periodo: "todos" }) })).toBe(0);

    // e de novo: não baixa nem lança tarifa duas vezes
    expect(await sp.sincronizarShopee({ transporte: f.transporte, agora: new Date("2026-12-15T15:00:00Z") })).toMatchObject({ baixas: 0 });
    expect(await prisma.lancamento.count({ where: { tipo: "PAGAR" } })).toBe(1);
  });

  it("SKU que não casa fica sem vínculo; ligar o anúncio ao produto gera a venda", async () => {
    const f = shopeeFalsa();
    await conectar(f);
    f.pedidos.set("261205XYZ", pedido("261205XYZ", { item_list: [{ item_id: 222, item_name: "Suporte de headset", item_sku: "SEM-CADASTRO", model_id: 0, model_quantity_purchased: 1, model_discounted_price: 49.9 }] }));
    expect(await sp.sincronizarShopee({ transporte: f.transporte, agora: new Date("2026-12-06T12:00:00Z") })).toMatchObject({ semVinculo: 1, vendas: 0 });
    const a = await prisma.anuncioMarketplace.findFirstOrThrow({ where: { canal: "SHOPEE", anuncioId: "222" } });
    expect(a).toMatchObject({ sku: "SEM-CADASTRO", produtoId: null });
    await sp.vincularAnuncioShopee(a.id, "3D-VASO", { transporte: f.transporte, agora: new Date("2026-12-06T12:10:00Z") });
    expect((await prisma.pedidoMarketplace.findFirstOrThrow()).etapa).toBe("AGUARDANDO_LIBERACAO");
    expect(await prisma.venda.count()).toBe(1);
  });

  it("pedido cancelado na Shopee cancela a venda; não pago e anterior à data de corte não geram venda", async () => {
    const f = shopeeFalsa();
    await conectar(f);
    f.pedidos.set("A1", pedido("A1"));
    f.pedidos.set("A2", pedido("A2", { order_status: "UNPAID", pay_time: null }));
    f.pedidos.set("A3", pedido("A3", { create_time: seg("2026-11-20T10:00:00-03:00"), pay_time: seg("2026-11-20T10:00:00-03:00") }));
    await sp.sincronizarShopee({ transporte: f.transporte, agora: new Date("2026-12-06T12:00:00Z") });
    const etapas = Object.fromEntries((await prisma.pedidoMarketplace.findMany()).map((p) => [p.externoId, p.etapa]));
    expect(etapas).toEqual({ A1: "AGUARDANDO_LIBERACAO", A2: "AGUARDANDO_PAGAMENTO", A3: "IGNORADO" });
    f.pedidos.set("A1", pedido("A1", { order_status: "CANCELLED", cancel_reason: "BUYER_REQUEST" }));
    expect(await sp.sincronizarShopee({ transporte: f.transporte, agora: new Date("2026-12-07T12:00:00Z") })).toMatchObject({ cancelados: 1 });
    const v = await prisma.venda.findFirstOrThrow();
    expect(v.situacao).toBe("CANCELADA");
    expect(await prisma.$transaction((tx) => est.resumoProduto(tx, prod))).toMatchObject({ fisico: 10 });
  });

  it("aviso da Shopee só é aceito com o token secreto do endereço", async () => {
    const f = shopeeFalsa();
    await conectar(f);
    expect(await sp.receberNotificacaoShopee("errado", { code: 3 }, { transporte: f.transporte })).toEqual({ status: 404 });
  });
});
