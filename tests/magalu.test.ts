import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;
process.env.CHAVE_SEGREDOS ??= "chave-de-teste-do-magalu-1234567";

const { prisma } = await import("@/lib/db");
const est = await import("@/lib/estoque/estoque");
const motor = await import("@/lib/marketplaces/motor/motor");
const anuncios = await import("@/lib/marketplaces/motor/anuncios");
const extras = await import("@/lib/marketplaces/motor/extras");
const mgl = await import("@/lib/marketplaces/magalu/magalu");
type PedidoMagalu = import("@/lib/marketplaces/magalu/magalu").PedidoMagalu;
type FinanceiroMagalu = import("@/lib/marketplaces/magalu/magalu").FinanceiroMagalu;
type SkuMagalu = import("@/lib/marketplaces/magalu/magalu").SkuMagalu;

const CLIENT_ID = "cli-magalu";
const SECRET = "segredo-magalu";
const CANAL = "canal-magalu-uuid";
const REDIRECT = "https://erp.exemplo.com.br/api/marketplaces/magalu/callback";

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

/** Open API de mentira: confere o token do ID Magalu (refresh de uso único) e responde como a Magalu. */
function magaluFalsa() {
  const pedidos = new Map<string, PedidoMagalu>();
  const financeiro: FinanceiroMagalu[] = [];
  const skus = new Map<string, SkuMagalu & { preco: number; de: number; estoque: number }>();
  const promos: { id: string; name: string; subscribed_at: string | null; status: string; validity: { starts_at: string; ends_at: string }; skus: Map<string, number> }[] = [];
  const chamadas: string[] = [];
  const consultasFinanceiro: [string, string][] = [];
  let tokens = 0;
  let refreshValido = "";
  const transporte = async (metodo: string, url: string, h: Record<string, string>, corpo: string | FormData | null) => {
    const u = new globalThis.URL(url);
    const q = u.searchParams;
    chamadas.push(`${metodo} ${u.pathname}`);
    const resp = (j: unknown, status = 200) => ({ status, corpo: JSON.stringify(j) });
    if (u.host === "id.magalu.com") {
      const json = h["Content-Type"] === "application/json";
      const b: Record<string, string> = json ? JSON.parse(String(corpo)) : Object.fromEntries(new URLSearchParams(String(corpo)));
      if (b.client_id !== CLIENT_ID || b.client_secret !== SECRET) return resp({ error: "invalid_client" }, 401);
      if (b.grant_type === "authorization_code" && (!json || b.code !== "COD123" || b.redirect_uri !== REDIRECT)) return resp({ error: "invalid_grant" }, 400);
      if (b.grant_type === "refresh_token" && (json || b.refresh_token !== refreshValido)) return resp({ error: "invalid_grant", error_description: "refresh usado" }, 400);
      tokens++;
      refreshValido = `ref-${tokens}`;
      return resp({ access_token: `acc-${tokens}`, refresh_token: refreshValido, expires_in: 7200 });
    }
    if (!h.Authorization?.startsWith("Bearer acc-")) return resp({ message: "unauthorized" }, 401);
    const pag = <T,>(l: T[]) => { const o = Number(q.get("_offset") ?? 0), lim = Number(q.get("_limit") ?? 20); return resp({ meta: { page: { count: l.length, offset: o, limit: lim } }, results: l.slice(o, o + lim) }); };
    if (u.pathname === "/seller/v1/portfolios/me") return resp({ tenant: { id: "ten-1" }, channel: { id: CANAL, name: "Magalu" }, seller: { id: "loja-3d", name: "MXTECH 3D" } });
    if (u.pathname === "/seller/v1/orders") {
      if (!q.get("updated_at__gte") || !q.get("updated_at__lte")) return resp({ message: "filtro" }, 422);
      return pag([...pedidos.values()]);
    }
    const mp = u.pathname.match(/^\/seller\/v1\/orders\/(.+)$/);
    if (mp) { const p = pedidos.get(decodeURIComponent(mp[1])); return p ? resp(p) : resp({ message: "not found" }, 404); }
    if (u.pathname === "/seller/v1/financial-analysis/orders") {
      const de = q.get("updated_at__gte")!, ate = q.get("updated_at__lte")!;
      consultasFinanceiro.push([de, ate]);
      if (new Date(ate).getTime() - new Date(de).getTime() > 15 * 86400_000) return resp({ message: "janela maior que 15 dias" }, 422);
      return pag(financeiro);
    }
    if (u.pathname === "/seller/v1/portfolios/skus") return pag([...skus.values()].map((s) => ({ sku: s.sku, title: s.title, status: s.status, active: s.active, images: s.images, url_marketplace: s.url_marketplace })));
    const mk = u.pathname.match(/^\/seller\/v1\/portfolios\/(skus|prices|stocks)\/(.+)$/);
    if (mk) {
      const s = skus.get(decodeURIComponent(mk[2]));
      if (!s) return resp({ message: "sku" }, 404);
      const b = corpo ? JSON.parse(String(corpo)) : null;
      if (mk[1] === "skus") { if (metodo === "PATCH") s.active = b.active; return resp(s); }
      if (mk[1] === "prices") {
        if (metodo === "PATCH") { if (b.channel?.id !== CANAL || b.normalizer !== 100) return resp({ message: "canal" }, 400); s.preco = b.price / 100; s.de = b.list_price / 100; return resp({ trace_id: "t" }, 202); }
        return resp({ results: [{ channel: { id: CANAL }, price: Math.round(s.preco * 100), list_price: Math.round(s.de * 100), normalizer: 100, currency: "BRL" }] });
      }
      if (metodo === "PATCH") { if (b.channel?.id !== CANAL || b.type !== "AVAILABLE") return resp({ message: "canal" }, 400); s.estoque = b.quantity; return resp({ trace_id: "t" }, 202); }
      return resp({ results: [{ channel: { id: CANAL }, quantity: s.estoque, type: "AVAILABLE" }, { channel: { id: CANAL }, quantity: 1, type: "RESERVED" }] });
    }
    if (u.pathname === "/seller/v1/promotions" && metodo === "GET") return pag(promos.filter((p) => q.getAll("status").includes(p.status)).map((p) => ({ id: p.id, name: p.name, status: p.status, subscribed_at: p.subscribed_at, type: { id: "absolute_discount" }, validity: p.validity })));
    if (u.pathname === "/seller/v1/promotions" && metodo === "POST") {
      const b = JSON.parse(String(corpo));
      if (b.type?.id !== "absolute_discount" || b.scope !== "seller_choice" || b.channel?.id !== CANAL) return resp({ message: "corpo" }, 400);
      const id = `promo-${promos.length + 1}`;
      promos.push({ id, name: b.name, subscribed_at: null, status: "pending", validity: b.validity, skus: new Map() });
      return resp({ id }, 201);
    }
    const mpr = u.pathname.match(/^\/seller\/v1\/promotions\/([^/]+)\/(skus|subscriptions|apply)(?:\/(.+))?$/);
    if (mpr) {
      const p = promos.find((x) => x.id === mpr[1]);
      if (!p) return resp({ message: "promo" }, 404);
      if (mpr[2] === "subscriptions") { if (p.subscribed_at) return resp({ message: "já inscrito" }, 409); p.subscribed_at = "2026-12-10T00:00:00Z"; p.status = "active"; return resp({}, 201); }
      if (mpr[2] === "apply") return p.subscribed_at ? resp({}, 202) : resp({ message: "sem adesão" }, 400);
      if (mpr[3]) {
        const s = decodeURIComponent(mpr[3]);
        if (metodo === "DELETE") { p.skus.delete(s); return resp({}, 204); }
        p.skus.set(s, JSON.parse(String(corpo)).price.promotional.value);
        return resp({}, 202);
      }
      return pag([...p.skus].map(([sku, v]) => ({ sku, status: "active", price: { original: { value: Math.round((skus.get(sku)?.preco ?? 0) * 100), normalizer: 100 }, promotional: { value: v, normalizer: 100 } } })));
    }
    return resp({ message: u.pathname }, 404);
  };
  return { pedidos, financeiro, skus, promos, chamadas, consultasFinanceiro, transporte };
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
  await motor.salvarConfig("MAGALU", {
    ativo: true, clientId: CLIENT_ID, segredo: SECRET, extra: "", redirectUri: REDIRECT, empresaId: "", contaBancariaId: "", situacaoVendaId: "", formaPagamentoId: "", canalVenda: "",
    importarDesde: "2026-12-01", cancelarAuto: true, sincronizarAuto: true, diasLiberacao: "30",
  });
});

async function conectar(f: ReturnType<typeof magaluFalsa>) {
  const link = new globalThis.URL(await motor.linkAutorizacao("MAGALU"));
  return motor.conectar("MAGALU", `${REDIRECT}?code=COD123&state=${link.searchParams.get("state")}`, { transporte: f.transporte });
}

const centavos = (v: number) => ({ value: Math.round(v * 100), normalizer: 100, currency: "BRL" });

const pedido = (code: string, m: { status?: string; entrega?: string } = {}): PedidoMagalu => ({
  id: `uuid-${code}`, code, status: m.status ?? "approved", purchased_at: "2026-12-05T13:00:00Z", approved_at: "2026-12-05T13:02:00Z", updated_at: "2026-12-05T13:05:00Z",
  customer: { name: "Joana Lima", document_number: "123.456.789-09", email: "joana@exemplo.com" },
  amounts: { total: 7980, normalizer: 100 },
  deliveries: [{ id: "d1", code: `${code}-1`, status: m.entrega ?? "approved", items: [{ info: { sku: "3D-VASO", name: "Vaso geométrico 3D", id: "p1" }, quantity: 2, unit_price: centavos(44.9), amounts: { discounts: [{ total: 1000, normalizer: 100 }] } }] }],
});

const transacao = (type: "CREDIT" | "DEBIT" | "INFO", category: string, valor: number, status = "concluded", quando = "2026-12-28T10:00:00Z") =>
  ({ type, category, value: Math.round(valor * 100), normalizer: 100, status, transaction_at: quando });

describe("conexão com a Magalu", () => {
  it("link do ID Magalu com escopos e escolha de loja; troca o código (JSON), guarda cifrado e lê o canal da loja", async () => {
    const f = magaluFalsa();
    const link = new globalThis.URL(await motor.linkAutorizacao("MAGALU"));
    expect(link.origin).toBe("https://id.magalu.com");
    expect(link.searchParams.get("choose_tenants")).toBe("true");
    expect(link.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(link.searchParams.get("scope")).toContain("open:order-financial-report-seller:read");
    expect(await conectar(f)).toEqual({ contaId: "loja-3d", contaNome: "MXTECH 3D" });
    const r = await prisma.integracaoMarketplace.findUniqueOrThrow({ where: { id: "MAGALU" } });
    expect(r.refreshTokenCifrado).toMatch(/^v1:/);
    expect(r.extras).toMatchObject({ canalId: CANAL });
  });

  it("renova o token vencido (refresh de uso único, por formulário) antes de chamar a API", async () => {
    const f = magaluFalsa();
    await conectar(f);
    await prisma.integracaoMarketplace.update({ where: { id: "MAGALU" }, data: { tokenExpiraEm: new Date(Date.now() - 1000) } });
    f.chamadas.length = 0;
    await motor.sincronizar("MAGALU", { transporte: f.transporte });
    expect(f.chamadas[0]).toBe("POST /oauth/token");
    await prisma.integracaoMarketplace.update({ where: { id: "MAGALU" }, data: { tokenExpiraEm: new Date(Date.now() - 1000) } });
    await expect(motor.sincronizar("MAGALU", { transporte: f.transporte })).resolves.toMatchObject({ erros: [] });
  });
});

describe("pedidos da Magalu", () => {
  it("pedido aprovado vira venda com o desconto; repasse com tudo pago baixa a conta e lança a tarifa", async () => {
    const f = magaluFalsa();
    await conectar(f);
    f.pedidos.set("LU-0001", pedido("LU-0001"));
    expect(await motor.sincronizar("MAGALU", { transporte: f.transporte, agora: new Date("2026-12-06T12:00:00Z") })).toMatchObject({ pedidos: 1, vendas: 1, baixas: 0, erros: [] });
    const p = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { canal_externoId: { canal: "MAGALU", externoId: "LU-0001" } } });
    expect(p.etapa).toBe("AGUARDANDO_LIBERACAO");
    const v = await prisma.venda.findUniqueOrThrow({ where: { id: p.vendaId! }, include: { cliente: true, itens: true } });
    expect(v.canal).toBe("Magalu");
    expect(Number(v.itens[0].valorUnit)).toBe(39.9);
    expect(v.cliente?.nome).toBe("Joana Lima");
    expect(await prisma.$transaction((tx) => est.resumoProduto(tx, prod))).toMatchObject({ fisico: 8 });
    const [l] = await prisma.lancamento.findMany({ where: { origemTipo: "VENDA", origemId: v.id } });
    expect(iso(l.vencimento)).toBe("2027-01-04");

    // ainda não pago ao vendedor: nada
    f.financeiro.push({ external_id: "LU-0001", transactions: [transacao("CREDIT", "SALE", 79.8, "ready"), transacao("DEBIT", "COMMISSION", 12.77, "ready"), transacao("DEBIT", "FEE", 10, "ready"), transacao("INFO", "SALE", 79.8)] });
    expect(await motor.sincronizar("MAGALU", { transporte: f.transporte, agora: new Date("2026-12-10T12:00:00Z") })).toMatchObject({ baixas: 0, erros: [] });

    // tudo pago: baixa na data da última transação
    for (const t of f.financeiro[0].transactions!) t.status = "concluded";
    expect(await motor.sincronizar("MAGALU", { transporte: f.transporte, agora: new Date("2026-12-29T12:00:00Z") })).toMatchObject({ baixas: 1, erros: [] });
    expect(f.consultasFinanceiro.length).toBeGreaterThan(1); // janelas de até 15 dias
    const pago = await prisma.lancamento.findUniqueOrThrow({ where: { id: l.id }, include: { contaBancaria: true } });
    expect(iso(pago.pagoEm!)).toBe("2026-12-28");
    expect(pago.contaBancaria?.nome).toBe("Magalu");
    const tarifa = await prisma.lancamento.findFirstOrThrow({ where: { tipo: "PAGAR" } });
    expect(Number(tarifa.valor)).toBe(22.77);
    expect(tarifa.observacao).toMatch(/comissão.*tarifas/);
    const { whereVendas } = await import("@/lib/vendas/pedidos");
    expect(await prisma.venda.count({ where: await whereVendas("PEDIDO", { origem: "magalu", periodo: "todos" }) })).toBe(1);
  });

  it("pedido novo não vira venda; cancelado cancela a venda e devolve o estoque", async () => {
    const f = magaluFalsa();
    await conectar(f);
    f.pedidos.set("M1", pedido("M1"));
    f.pedidos.set("M2", pedido("M2", { status: "new", entrega: "new" }));
    await motor.sincronizar("MAGALU", { transporte: f.transporte, agora: new Date("2026-12-06T12:00:00Z") });
    expect(Object.fromEntries((await prisma.pedidoMarketplace.findMany()).map((p) => [p.externoId, p.etapa]))).toEqual({ M1: "AGUARDANDO_LIBERACAO", M2: "AGUARDANDO_PAGAMENTO" });
    f.pedidos.set("M1", pedido("M1", { status: "cancelled", entrega: "cancelled" }));
    expect(await motor.sincronizar("MAGALU", { transporte: f.transporte, agora: new Date("2026-12-07T12:00:00Z") })).toMatchObject({ cancelados: 1 });
    expect((await prisma.venda.findFirstOrThrow()).situacao).toBe("CANCELADA");
    expect(await prisma.$transaction((tx) => est.resumoProduto(tx, prod))).toMatchObject({ fisico: 10 });
  });

  it("traduz situação e marca do histórico", () => {
    expect(mgl.traduzirPedidoMagalu(pedido("X", { status: "approved", entrega: "shipped" }))).toMatchObject({ situacao: "PAGO", marcaHistorico: "enviado" });
    expect(mgl.repasseMagalu({ external_id: "X", transactions: [transacao("INFO", "SALE", 10)] })).toBeNull();
  });
});

describe("anúncios e promoções da Magalu", () => {
  it("importa SKU com preço e estoque do canal; preço, estoque, pausa e preço promocional", async () => {
    const f = magaluFalsa();
    await conectar(f);
    f.skus.set("3D-VASO", { sku: "3D-VASO", title: "Vaso geométrico 3D", status: "PUBLISHED", active: true, images: [{ reference: "https://img/x.jpg" }], url_marketplace: [{ channel: "magalu", url: "https://www.magazineluiza.com.br/x" }], preco: 39.9, de: 49.9, estoque: 3 });
    await anuncios.importarAnuncios("MAGALU", { transporte: f.transporte });
    const a = await prisma.anuncioMarketplace.findFirstOrThrow({ where: { canal: "MAGALU" } });
    expect(a).toMatchObject({ anuncioId: "3D-VASO", produtoId: prod, status: "active", permalink: "https://www.magazineluiza.com.br/x", estoqueCanal: 3 });
    expect(Number(a.preco)).toBe(39.9);

    await anuncios.alterarAnuncio(a.id, { preco: 44.9 }, { transporte: f.transporte });
    expect(f.skus.get("3D-VASO")).toMatchObject({ preco: 44.9, de: 49.9 });

    await prisma.integracaoMarketplace.update({ where: { id: "MAGALU" }, data: { sincronizarEstoque: true } });
    expect(await anuncios.sincronizarEstoque("MAGALU", { transporte: f.transporte })).toMatchObject({ enviados: 1, erros: [] });
    expect(f.skus.get("3D-VASO")!.estoque).toBe(10);

    await anuncios.alterarAnuncio(a.id, { status: "paused" }, { transporte: f.transporte });
    expect(f.skus.get("3D-VASO")!.active).toBe(false);
    await anuncios.alterarAnuncio(a.id, { status: "active" }, { transporte: f.transporte });
    expect(f.skus.get("3D-VASO")!.active).toBe(true);

    const r = await extras.criarPromocao({ anuncioRefId: a.id, preco: 35, inicio: new Date("2026-12-10T03:00:00Z"), fim: new Date("2026-12-20T02:59:00Z") }, { transporte: f.transporte });
    expect(r.promocaoId).toBe("promo-1");
    expect(f.promos[0]).toMatchObject({ subscribed_at: expect.any(String), status: "active" });
    expect(f.promos[0].skus.get("3D-VASO")).toBe(3500);
    const pr = await prisma.promocaoMarketplace.findFirstOrThrow({ where: { canal: "MAGALU" } });
    expect(Number(pr.precoPromo)).toBe(35);
    await extras.sairPromocao(pr.id, { transporte: f.transporte });
    expect(f.promos[0].skus.size).toBe(0);
  });
});
