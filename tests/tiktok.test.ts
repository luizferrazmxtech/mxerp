import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { createHmac } from "node:crypto";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;
process.env.CHAVE_SEGREDOS ??= "chave-de-teste-do-tiktok-shop-12";

const { prisma } = await import("@/lib/db");
const est = await import("@/lib/estoque/estoque");
const motor = await import("@/lib/marketplaces/motor/motor");
const canais = await import("@/lib/marketplaces/motor/canais");
const tt = await import("@/lib/marketplaces/tiktok/tiktok");

const APP_KEY = "6abc123";
const SECRET = "segredo-do-app-tiktok";

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

type Linha = { product_id: string; product_name: string; sku_id: string; seller_sku: string; original_price: string; seller_discount?: string; sale_price?: string };
type Pedido = { id: string; status: string; create_time: number; paid_time?: number; update_time: number; user_id: string; cpf?: string; recipient_address?: { name: string }; payment?: { total_amount: string }; line_items: Linha[]; cancel_reason?: string };
type Transacao = { order_id: string; settlement_amount: string; fee_amount?: string; shipping_cost_amount?: string };

/** TikTok Shop de mentira: confere a assinatura de cada chamada e responde como a API 202309. */
function tiktokFalso() {
  const pedidos = new Map<string, Pedido>();
  const extratos: { id: string; statement_time: number; transacoes: Transacao[] }[] = [];
  const chamadas: string[] = [];
  let tokens = 0;
  const transporte = async (metodo: string, url: string, h: Record<string, string>, corpo: string | FormData | null) => {
    const u = new globalThis.URL(url);
    const q = Object.fromEntries(u.searchParams);
    chamadas.push(`${metodo} ${u.pathname}`);
    const resp = (data: unknown) => ({ status: 200, corpo: JSON.stringify({ code: 0, message: "Success", data }) });
    if (u.host === "auth.tiktok-shops.com") {
      if (q.app_key !== APP_KEY || q.app_secret !== SECRET) return { status: 200, corpo: JSON.stringify({ code: 36004001, message: "invalid app" }) };
      if (u.pathname === "/api/v2/token/get" && q.auth_code !== "codigo-bom") return { status: 200, corpo: JSON.stringify({ code: 36004003, message: "auth code invalid" }) };
      tokens++;
      const agora = Math.floor(Date.now() / 1000);
      return resp({ access_token: `acc-${tokens}`, access_token_expire_in: agora + 7 * 86400, refresh_token: `ref-${tokens}`, refresh_token_expire_in: agora + 60 * 86400, seller_name: "MXTECH 3D" });
    }
    const b = typeof corpo === "string" ? corpo : "";
    const esperado = tt.assinarTikTok(SECRET, u.pathname, q, b);
    if (q.sign !== esperado) return { status: 200, corpo: JSON.stringify({ code: 106001, message: "Invalid credentials" }) };
    if (!h["x-tts-access-token"]?.startsWith("acc-")) return { status: 401, corpo: JSON.stringify({ code: 105002, message: "Expired credentials" }) };
    if (u.pathname === "/authorization/202309/shops") {
      if (q.shop_cipher) return { status: 200, corpo: JSON.stringify({ code: 106011, message: "shop_cipher not allowed" }) };
      return resp({ shops: [{ id: "7495", name: "MXTECH 3D", region: "BR", cipher: "ROW_cifra" }] });
    }
    if (q.shop_cipher !== "ROW_cifra") return { status: 200, corpo: JSON.stringify({ code: 106011, message: "shop_cipher missing" }) };
    if (u.pathname === "/order/202309/orders/search") return resp({ orders: [...pedidos.values()], next_page_token: "" });
    if (u.pathname === "/order/202309/orders") return resp({ orders: (q.ids ?? "").split(",").filter((x) => pedidos.has(x)).map((x) => pedidos.get(x)) });
    if (u.pathname === "/finance/202309/statements") return resp({ statements: extratos.map((e) => ({ id: e.id, statement_time: e.statement_time, payment_status: "PAID" })), next_page_token: "" });
    const m = u.pathname.match(/^\/finance\/202309\/statements\/([^/]+)\/statement_transactions$/);
    if (m) return resp({ statement_transactions: extratos.find((e) => e.id === m[1])?.transacoes ?? [], next_page_token: "" });
    if (u.pathname === "/product/202309/products/search") return resp({ products: [], next_page_token: "" });
    return { status: 404, corpo: JSON.stringify({ code: 404, message: u.pathname }) };
  };
  return { pedidos, extratos, chamadas, transporte };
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
  await motor.salvarConfig("TIKTOK", {
    ativo: true, clientId: APP_KEY, segredo: SECRET, extra: "7123456789", redirectUri: "https://erp.mxtech.inf.br/api/marketplaces/tiktok/callback", empresaId: "", contaBancariaId: "",
    situacaoVendaId: "", formaPagamentoId: "", canalVenda: "", importarDesde: "2026-12-01", cancelarAuto: true, sincronizarAuto: true, diasLiberacao: "15",
  });
});

async function conectar(f: ReturnType<typeof tiktokFalso>) {
  const link = new globalThis.URL(await motor.linkAutorizacao("TIKTOK"));
  expect(link.searchParams.get("service_id")).toBe("7123456789");
  return motor.conectar("TIKTOK", `https://erp.mxtech.inf.br/api/marketplaces/tiktok/callback?code=codigo-bom&state=${link.searchParams.get("state")}`, { transporte: f.transporte });
}

/** O TikTok manda uma linha por unidade: 2 vasos = 2 linhas iguais. */
const pedido = (id: string, m: Partial<Pedido> = {}): Pedido => ({
  id, status: "AWAITING_SHIPMENT", create_time: seg("2026-12-05T10:00:00-03:00"), paid_time: seg("2026-12-05T10:02:00-03:00"), update_time: seg("2026-12-05T10:02:00-03:00"),
  user_id: "u-55", cpf: "52998224725", recipient_address: { name: "Joana Lima" }, payment: { total_amount: "79.80" },
  line_items: [1, 2].map(() => ({ product_id: "111", product_name: "Vaso geométrico 3D", sku_id: "s-1", seller_sku: "3D-VASO", original_price: "39.90", sale_price: "35.90" })),
  ...m,
});

describe("contas do TikTok Shop", () => {
  it("tarifa padrão de 2026: até R$ 50 16% + R$ 4; acima, 12% + R$ 6 (com a taxa de envio)", () => {
    const f = canais.CANAIS.TIKTOK.faixasPadrao;
    expect(canais.tarifaFaixa(40, f)).toEqual({ pct: 16, fixa: 4, total: 10.4 });
    expect(canais.tarifaFaixa(100, f)).toEqual({ pct: 12, fixa: 6, total: 18 });
    expect(motor.lerFaixas("0; 10; 4\n50;6;6", f)).toEqual([{ de: 0, pct: 10, fixa: 4 }, { de: 50, pct: 6, fixa: 6 }]);
    expect(() => motor.lerFaixas("10; 10; 4", f)).toThrow(/começar em 0/);
  });

  it("assinatura igual à da documentação (segredo + caminho + parâmetros em ordem + corpo + segredo)", () => {
    const s = tt.assinarTikTok("seg", "/order/202309/orders", { timestamp: "1700000000", app_key: "k", sign: "x", access_token: "t" }, '{"a":1}');
    expect(s).toBe(createHmac("sha256", "seg").update('seg/order/202309/ordersapp_keyktimestamp1700000000{"a":1}seg').digest("hex"));
  });

  it("junta as linhas iguais do pedido e usa o preço menos o desconto do vendedor", () => {
    const p = tt.traduzirPedidoTikTok(pedido("1", { line_items: [...pedido("1").line_items, { product_id: "222", product_name: "Suporte", sku_id: "s-2", seller_sku: "X", original_price: "50", seller_discount: "5" }] }) as never);
    expect(p.situacao).toBe("PAGO");
    expect(p.itens.map((i) => [i.sku, i.quantidade, i.precoUnit])).toEqual([["3D-VASO", 2, 39.9], ["X", 1, 45]]);
    expect(tt.traduzirPedidoTikTok(pedido("2", { status: "UNPAID", paid_time: undefined }) as never).situacao).toBe("AGUARDANDO_PAGAMENTO");
  });
});

describe("conexão com o TikTok Shop", () => {
  it("troca o código pelo token, guarda cifrado e lê a loja do Brasil; recusa código de outra tentativa", async () => {
    const f = tiktokFalso();
    await motor.linkAutorizacao("TIKTOK");
    await expect(motor.conectar("TIKTOK", "https://x/cb?code=codigo-bom&state=outro", { transporte: f.transporte })).rejects.toThrow(/antigo/);
    expect(await conectar(f)).toEqual({ contaId: "7495", contaNome: "MXTECH 3D" });
    const r = await prisma.integracaoMarketplace.findUniqueOrThrow({ where: { id: "TIKTOK" } });
    expect(r.accessTokenCifrado).toMatch(/^v1:/);
    expect(r.clientSecretCifrado).not.toContain(SECRET);
    expect(r.extras).toMatchObject({ servicoId: "7123456789", cipher: "ROW_cifra" });
    expect(await motor.canaisConectados()).toEqual(["TIKTOK"]);
  });

  it("renova o token vencido antes de chamar a API", async () => {
    const f = tiktokFalso();
    await conectar(f);
    await prisma.integracaoMarketplace.update({ where: { id: "TIKTOK" }, data: { tokenExpiraEm: new Date(Date.now() - 1000) } });
    await motor.sincronizar("TIKTOK", { transporte: f.transporte });
    expect(f.chamadas).toContain("GET /api/v2/token/refresh");
    expect((await prisma.integracaoMarketplace.findUniqueOrThrow({ where: { id: "TIKTOK" } })).tokenExpiraEm!.getTime()).toBeGreaterThan(Date.now());
  });
});

describe("pedidos do TikTok Shop", () => {
  it("pedido pago vira venda; no repasse baixa a conta e lança a tarifa; rodar de novo não duplica", async () => {
    const f = tiktokFalso();
    await conectar(f);
    f.pedidos.set("5770001", pedido("5770001"));
    expect(await motor.sincronizar("TIKTOK", { transporte: f.transporte, agora: new Date("2026-12-06T12:00:00Z") })).toMatchObject({ pedidos: 1, vendas: 1, baixas: 0, erros: [] });
    const p = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { canal_externoId: { canal: "TIKTOK", externoId: "5770001" } } });
    expect(p).toMatchObject({ etapa: "AGUARDANDO_LIBERACAO", compradorDocumento: "52998224725" });
    const v = await prisma.venda.findUniqueOrThrow({ where: { id: p.vendaId! }, include: { cliente: true } });
    expect(v.canal).toBe("TikTok Shop");
    expect(Number(v.total)).toBe(79.8);
    expect(v.cliente?.nome).toBe("Joana Lima");
    expect(await prisma.$transaction((tx) => est.resumoProduto(tx, prod))).toMatchObject({ fisico: 8 });
    const [l] = await prisma.lancamento.findMany({ where: { origemTipo: "VENDA", origemId: v.id }, include: { formaPagamento: true } });
    expect(iso(l.vencimento)).toBe("2026-12-20");
    expect(l.formaPagamento?.nome).toBe("TikTok Shop");

    // de novo antes do repasse: nada muda
    expect(await motor.sincronizar("TIKTOK", { transporte: f.transporte, agora: new Date("2026-12-07T12:00:00Z") })).toMatchObject({ vendas: 0, baixas: 0 });
    expect(await prisma.venda.count()).toBe(1);

    // o TikTok repassa
    f.extratos.push({ id: "st-1", statement_time: seg("2026-12-18T09:00:00-03:00"), transacoes: [{ order_id: "5770001", settlement_amount: "61.20", fee_amount: "-14.60", shipping_cost_amount: "-4.00" }] });
    expect(await motor.sincronizar("TIKTOK", { transporte: f.transporte, agora: new Date("2026-12-18T15:00:00Z") })).toMatchObject({ baixas: 1, erros: [] });
    const pago = await prisma.lancamento.findUniqueOrThrow({ where: { id: l.id }, include: { contaBancaria: true } });
    expect(iso(pago.pagoEm!)).toBe("2026-12-18");
    expect(pago.contaBancaria?.nome).toBe("TikTok Shop");
    const tarifa = await prisma.lancamento.findFirstOrThrow({ where: { tipo: "PAGAR" }, include: { categoria: true } });
    expect(Number(tarifa.valor)).toBe(18.6);
    expect(tarifa.categoria.nome).toBe("Tarifas de marketplace");
    expect(tarifa.observacao).toContain("tarifas do TikTok");
    const hist = await prisma.vendaHistorico.findMany({ where: { vendaId: v.id, usuarioNome: "TikTok Shop" }, orderBy: { createdAt: "asc" } });
    expect(hist.map((h) => h.descricao).join(" | ")).toMatch(/TikTok Shop.*repassou o pedido 5770001/);
    const { whereVendas } = await import("@/lib/vendas/pedidos");
    expect(await prisma.venda.count({ where: await whereVendas("PEDIDO", { origem: "tiktok", periodo: "todos" }) })).toBe(1);
    expect(await prisma.venda.count({ where: await whereVendas("PEDIDO", { origem: "shopee", periodo: "todos" }) })).toBe(0);

    // e de novo: não baixa nem lança tarifa duas vezes
    expect(await motor.sincronizar("TIKTOK", { transporte: f.transporte, agora: new Date("2026-12-19T15:00:00Z") })).toMatchObject({ baixas: 0 });
    expect(await prisma.lancamento.count({ where: { tipo: "PAGAR" } })).toBe(1);
  });

  it("SKU que não casa fica sem vínculo; ligar o anúncio ao produto gera a venda", async () => {
    const f = tiktokFalso();
    await conectar(f);
    f.pedidos.set("5770002", pedido("5770002", { line_items: [{ product_id: "222", product_name: "Suporte de headset", sku_id: "s-9", seller_sku: "SEM-CADASTRO", original_price: "49.90" }] }));
    expect(await motor.sincronizar("TIKTOK", { transporte: f.transporte, agora: new Date("2026-12-06T12:00:00Z") })).toMatchObject({ semVinculo: 1, vendas: 0 });
    const a = await prisma.anuncioMarketplace.findFirstOrThrow({ where: { canal: "TIKTOK", anuncioId: "222" } });
    expect(a).toMatchObject({ sku: "SEM-CADASTRO", produtoId: null });
    await motor.vincularAnuncio(a.id, "3D-VASO", { transporte: f.transporte, agora: new Date("2026-12-06T12:10:00Z") });
    expect((await prisma.pedidoMarketplace.findFirstOrThrow()).etapa).toBe("AGUARDANDO_LIBERACAO");
    expect(await prisma.venda.count()).toBe(1);
  });

  it("pedido cancelado cancela a venda; não pago e anterior à data de corte não geram venda", async () => {
    const f = tiktokFalso();
    await conectar(f);
    f.pedidos.set("A1", pedido("A1"));
    f.pedidos.set("A2", pedido("A2", { status: "UNPAID", paid_time: undefined }));
    f.pedidos.set("A3", pedido("A3", { create_time: seg("2026-11-20T10:00:00-03:00"), paid_time: seg("2026-11-20T10:00:00-03:00") }));
    await motor.sincronizar("TIKTOK", { transporte: f.transporte, agora: new Date("2026-12-06T12:00:00Z") });
    const etapas = Object.fromEntries((await prisma.pedidoMarketplace.findMany()).map((p) => [p.externoId, p.etapa]));
    expect(etapas).toEqual({ A1: "AGUARDANDO_LIBERACAO", A2: "AGUARDANDO_PAGAMENTO", A3: "IGNORADO" });
    f.pedidos.set("A1", pedido("A1", { status: "CANCELLED", cancel_reason: "Buyer changed mind" }));
    expect(await motor.sincronizar("TIKTOK", { transporte: f.transporte, agora: new Date("2026-12-07T12:00:00Z") })).toMatchObject({ cancelados: 1 });
    const v = await prisma.venda.findFirstOrThrow();
    expect(v.situacao).toBe("CANCELADA");
    expect(await prisma.$transaction((tx) => est.resumoProduto(tx, prod))).toMatchObject({ fisico: 10 });
  });

  it("aviso só é aceito com o token do endereço e a assinatura do TikTok; o aviso de pedido gera a venda", async () => {
    const f = tiktokFalso();
    await conectar(f);
    const r = await prisma.integracaoMarketplace.findUniqueOrThrow({ where: { id: "TIKTOK" } });
    f.pedidos.set("5770003", pedido("5770003"));
    const corpo = JSON.stringify({ type: 1, shop_id: "7495", data: { order_id: "5770003", order_status: "AWAITING_SHIPMENT" } });
    const assinado = new Headers({ Authorization: tt.assinarAvisoTikTok(APP_KEY, SECRET, corpo) });
    expect(await motor.receberNotificacao("TIKTOK", "errado", assinado, corpo, { transporte: f.transporte })).toEqual({ status: 404 });
    expect(await motor.receberNotificacao("TIKTOK", r.webhookToken!, new Headers({ Authorization: "falsa" }), corpo, { transporte: f.transporte })).toEqual({ status: 401 });
    const outra = JSON.stringify({ type: 1, shop_id: "999", data: { order_id: "5770003" } });
    expect(await motor.receberNotificacao("TIKTOK", r.webhookToken!, new Headers({ Authorization: tt.assinarAvisoTikTok(APP_KEY, SECRET, outra) }), outra, { transporte: f.transporte })).toMatchObject({ ignorado: "outra loja" });
    expect(await motor.receberNotificacao("TIKTOK", r.webhookToken!, assinado, corpo, { transporte: f.transporte, agora: new Date("2026-12-06T12:00:00Z") })).toMatchObject({ status: 200, etapa: "AGUARDANDO_LIBERACAO" });
    expect(await prisma.venda.count()).toBe(1);
  });
});
