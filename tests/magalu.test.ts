import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { createHmac } from "node:crypto";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;
process.env.CHAVE_SEGREDOS ??= "chave-de-teste-do-magalu-1234567";

const { prisma } = await import("@/lib/db");
const est = await import("@/lib/estoque/estoque");
const motor = await import("@/lib/marketplaces/motor/motor");
const anuncios = await import("@/lib/marketplaces/motor/anuncios");
const extras = await import("@/lib/marketplaces/motor/extras");
const atend = await import("@/lib/marketplaces/motor/atendimento");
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
  const criados: Record<string, unknown>[] = [];
  const consultasFinanceiro: [string, string][] = [];
  const perguntas: { id: string; status: string; question: { message: string; when_at: string; owner: { name: string }; product: { sku: string } }; answer?: { message: string } }[] = [];
  const tickets: { id: string; protocol: string; closed: boolean; status: string; type: string; reason: string; order: { code: string; id: string }[]; created_at: string; updated_at: string }[] = [];
  const mensagens: { ticket: string; corpo: Record<string, unknown> }[] = [];
  const inscricoes: Record<string, unknown>[] = [];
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
    if (u.host === "services.magalu.com") {
      if (u.pathname === "/v0/questions") return pag(perguntas.filter((x) => x.status === q.get("status")));
      const ma = u.pathname.match(/^\/v0\/questions\/([^/]+)\/answer$/);
      const x = ma && perguntas.find((y) => y.id === decodeURIComponent(ma[1]));
      if (!x) return resp({ message: "pergunta" }, 404);
      x.answer = { message: JSON.parse(String(corpo)).message };
      x.status = "APPROVED";
      return resp({ message: x.answer.message, moderation: { status: "WAITING_MODERATION" } }, 202);
    }
    if (u.pathname === "/v1/onboarding/signup" && metodo === "PUT") {
      const b = JSON.parse(String(corpo));
      inscricoes.push(b);
      if (!String(b.webhook).startsWith("https://")) return resp({ message: "Unprocessable entity" }, 422);
      return resp({ subscriptions: ["orders_order", "orders_delivery", "sac_ticket"].map((topic) => ({ id: `s-${topic}`, topic, parameters: { url: b.webhook, secret: "whsec_teste" } })) }, 201);
    }
    const md = u.pathname.match(/^\/seller\/v1\/deliveries\/(.+)$/);
    if (md) { const p = [...pedidos.values()].find((x) => x.deliveries?.some((e) => e.id === decodeURIComponent(md[1]))); return p ? resp({ id: md[1], order: { id: p.id, code: p.code } }) : resp({ message: "entrega" }, 404); }
    if (u.pathname === "/seller/v0/tickets") {
      return pag(tickets.filter((t) => (!q.get("status") || t.status === q.get("status")) && (!q.get("type") || t.type === q.get("type")) && (!q.get("order__code") || t.order[0].code === q.get("order__code"))));
    }
    const mt = u.pathname.match(/^\/seller\/v0\/tickets\/([^/]+)\/messages$/);
    if (mt && metodo === "POST") {
      const t = tickets.find((x) => x.id === mt[1]);
      if (!t || t.closed) return resp({ message: "ticket" }, 404);
      const b = JSON.parse(String(corpo));
      if (b.destination !== "customer" || !b.owner?.name || !b.owner?.code) return resp({ message: "corpo" }, 422);
      mensagens.push({ ticket: t.id, corpo: b });
      t.status = "waiting_customer";
      return resp({ id: "m1" }, 201);
    }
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
    if (u.pathname === "/seller/v1/portfolios/categories") return q.get("name")?.toLowerCase().includes("vaso") ? resp({ results: [{ id: "cat-uuid-1", name: "Vasos", path: "Casa > Decoração > Vasos" }] }) : resp({ results: [] });
    const mc = u.pathname.match(/^\/seller\/v1\/portfolios\/categories\/([^/]+)\/(attributes|datasheet)$/);
    if (mc) return pag(mc[2] === "attributes" ? [{ name: "Cor", display_name: "Cor", required: "required", choices: ["Branco", "Preto"], active: true }] : [{ name: "Material", display_name: "Material", required: "optional", choices: null, active: true }]);
    if (u.pathname === "/seller/v1/portfolios/skus" && metodo === "POST") {
      const b = JSON.parse(String(corpo));
      criados.push(b);
      skus.set(b.sku, { sku: b.sku, title: b.title, status: "UNDER_REVIEW", active: true, images: b.images, preco: 0, de: 0, estoque: 0 });
      return resp({ trace_id: "t" }, 202);
    }
    const mpost = u.pathname.match(/^\/seller\/v1\/portfolios\/(prices|stocks)\/(.+)$/);
    if (mpost && metodo === "POST") {
      const s = skus.get(decodeURIComponent(mpost[2]))!;
      const b = JSON.parse(String(corpo));
      if (mpost[1] === "prices") { s.preco = b.price / 100; s.de = b.list_price / 100; } else s.estoque = b.quantity;
      return resp({ trace_id: "t" }, 202);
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
  return { pedidos, financeiro, skus, promos, chamadas, criados, consultasFinanceiro, perguntas, tickets, mensagens, inscricoes, transporte };
}

let prod = "";
const iso = (d: Date) => d.toISOString().slice(0, 10);

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "PedidoMarketplace","PerguntaMarketplace","ReclamacaoMarketplace","AnuncioMarketplace","PromocaoMarketplace","IntegracaoMarketplace","Anexo","Lancamento","VendaItem","Venda","Reserva","MovimentoEstoque","Saldo","Produto","Local","Deposito","Pessoa","Sequencia" CASCADE`);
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

describe("publicar na Magalu", () => {
  it("procura a categoria pelo título, pede os campos da categoria e cria o SKU com foto por link assinado, preço e estoque", async () => {
    const f = magaluFalsa();
    await conectar(f);
    const campo = (await prisma.campoExtra.findFirst({ where: { entidade: "PRODUTO", nome: { equals: "marca", mode: "insensitive" } } })) ?? (await prisma.campoExtra.create({ data: { entidade: "PRODUTO", nome: "Marca" } }));
    await prisma.produto.update({ where: { id: prod }, data: { pesoBruto: 0.3, altura: 20, largura: 12, comprimento: 12, gtin: "7891234567895", ncm: "3924.90.00", camposExtras: { [campo.id]: "MXTECH 3D" } } });
    const foto = await prisma.anexo.create({ data: { entidade: "FOTO_PRODUTO", entidadeId: prod, nome: "vaso.jpg", tipo: "image/jpeg", tamanho: 3, dados: Buffer.from([1, 2, 3]) } });

    const cats = await anuncios.sugerirCategorias("MAGALU", "Vaso geométrico impresso 3D", { transporte: f.transporte });
    expect(cats[0]).toEqual({ id: "cat-uuid-1", nome: "Casa > Decoração > Vasos" });
    const attrs = await anuncios.atributosCategoria("MAGALU", "cat-uuid-1", { transporte: f.transporte });
    expect(attrs.map((a) => [a.id, a.obrigatorio])).toEqual([["a:Cor", true], ["f:Material", false]]);

    await expect(anuncios.publicarProduto("MAGALU", { produtoId: prod, titulo: "Vaso geométrico 3D", categoriaId: "cat-uuid-1", preco: 49.9, quantidade: 5, descricao: "Vaso", atributos: {} }, { transporte: f.transporte })).rejects.toThrow(/Cor/);
    const a = await anuncios.publicarProduto("MAGALU", { produtoId: prod, titulo: "Vaso geométrico 3D", categoriaId: "cat-uuid-1", preco: 49.9, quantidade: 5, descricao: "Vaso <b>lindo</b>", atributos: { "a:Cor": "branco", "f:Material": "PLA" } }, { transporte: f.transporte });
    expect(a).toMatchObject({ anuncioId: "3D-VASO", produtoId: prod });
    const b = f.criados[0] as { brand: string; category: { id: string }; channels: { id: string }[]; identifiers: unknown[]; attributes: unknown[]; datasheet: unknown[]; images: { reference: string }[]; dimensions: { weight: { value: number } }[]; description: string; ncm: string };
    expect(b).toMatchObject({ brand: "MXTECH 3D", category: { id: "cat-uuid-1" }, channels: [{ id: CANAL }], identifiers: [{ type: "ean", value: "7891234567895" }], attributes: [{ name: "Cor", value: "Branco" }], datasheet: [{ name: "Material", value: "PLA" }], description: "Vaso lindo", ncm: "39249000" });
    expect(b.dimensions[0].weight.value).toBe(300);
    expect(f.skus.get("3D-VASO")).toMatchObject({ preco: 49.9, estoque: 5 });

    // a foto abre pelo link assinado (sem login) e não abre com a assinatura errada
    const link = new globalThis.URL(b.images[0].reference);
    expect(link.origin).toBe("https://erp.exemplo.com.br");
    const [, , , , id, assinatura] = link.pathname.split("/");
    expect(id).toBe(foto.id);
    const { GET } = await import("@/app/api/marketplaces/foto/[id]/[assinatura]/route");
    const ok = await GET(new Request(link), { params: Promise.resolve({ id, assinatura }) });
    expect(ok.status).toBe(200);
    expect([...new Uint8Array(await ok.arrayBuffer())]).toEqual([1, 2, 3]);
    expect((await GET(new Request(link), { params: Promise.resolve({ id, assinatura: "x".repeat(32) + ".jpg" }) })).status).toBe(404);

    // o lote não publica sozinho na Magalu (categoria precisa ser escolhida)
    expect(await anuncios.publicarAutomatico("MAGALU", prod, { transporte: f.transporte })).toMatchObject({ ok: false });
  });
});

describe("atendimento e avisos da Magalu", () => {
  const assinar = (corpo: string, ts: string, seg = "whsec_teste") => `sha256=${createHmac("sha256", seg).update(`${ts}.${corpo}`).digest("hex")}`;
  const aviso = (corpo: object, seg?: string) => {
    const c = JSON.stringify(corpo);
    const ts = String(Math.floor(Date.now() / 1000));
    return { corpo: c, h: new Headers({ "X-Timestamp": ts, "X-Signature-256": `sha256=velha,${assinar(c, ts, seg)}` }) };
  };

  it("ao conectar se inscreve nos avisos (https), guarda o segredo cifrado e só aceita aviso assinado da própria loja", async () => {
    const f = magaluFalsa();
    await conectar(f);
    const r = await prisma.integracaoMarketplace.findUniqueOrThrow({ where: { id: "MAGALU" } });
    expect(f.inscricoes[0].webhook).toBe(`https://erp.exemplo.com.br/api/marketplaces/magalu/notificacoes/${r.webhookToken}`);
    const ex = r.extras as Record<string, string>;
    expect(ex.webhookSegredos).toMatch(/^v1:/);
    expect(ex.webhookSegredos).not.toContain("whsec_teste");
    expect(ex.webhookTopicos).toContain("orders_order");

    f.pedidos.set("MGL-9", pedido("MGL-9"));
    const certo = aviso({ topic: "orders_order", tenant_id: "ten-1", data: { status: "CREATION", params: { id: "MGL-9" }, resource: "/seller/v1/orders/MGL-9" } });
    expect(await motor.receberNotificacao("MAGALU", "token-errado", certo.h, certo.corpo, { transporte: f.transporte })).toMatchObject({ status: 404 });
    const falso = aviso({ topic: "orders_order", tenant_id: "ten-1", data: { params: { id: "MGL-9" } } }, "whsec_outro");
    expect(await motor.receberNotificacao("MAGALU", r.webhookToken!, falso.h, falso.corpo, { transporte: f.transporte })).toMatchObject({ status: 401 });
    expect(await prisma.venda.count()).toBe(0);
    expect(await motor.receberNotificacao("MAGALU", r.webhookToken!, certo.h, certo.corpo, { transporte: f.transporte })).toMatchObject({ status: 200, etapa: "AGUARDANDO_LIBERACAO" });
    expect(await prisma.venda.count()).toBe(1);

    // aviso de entrega: acha o pedido pela entrega
    f.pedidos.set("MGL-9", pedido("MGL-9", { entrega: "shipped" }));
    const entrega = aviso({ topic: "orders_delivery", tenant_id: "ten-1", data: { params: { id: "d1" } } });
    expect(await motor.receberNotificacao("MAGALU", r.webhookToken!, entrega.h, entrega.corpo, { transporte: f.transporte })).toMatchObject({ status: 200 });
    const outra = aviso({ topic: "orders_order", tenant_id: "ten-2", data: { params: { id: "MGL-9" } } });
    expect(await motor.receberNotificacao("MAGALU", r.webhookToken!, outra.h, outra.corpo, { transporte: f.transporte })).toMatchObject({ status: 200, ignorado: "outra loja" });
  });

  it("perguntas dos anúncios: entram sem nota e são respondidas daqui", async () => {
    const f = magaluFalsa();
    await conectar(f);
    f.perguntas.push({ id: "q1", status: "WAITING_RESPONSE", question: { message: "Tem na cor preta?", when_at: "2026-12-10T12:00:00Z", owner: { name: "Ana" }, product: { sku: "3D-VASO" } } });
    f.perguntas.push({ id: "q0", status: "APPROVED", question: { message: "Qual o tamanho?", when_at: "2026-12-09T12:00:00Z", owner: { name: "Bia" }, product: { sku: "3D-VASO" } }, answer: { message: "15 cm" } });
    const res = await atend.sincronizarAtendimento("MAGALU", { transporte: f.transporte });
    expect(res).toMatchObject({ avaliacoes: 2, erros: [] });
    const q1 = await prisma.perguntaMarketplace.findFirstOrThrow({ where: { canal: "MAGALU", externoId: "q1" } });
    expect(q1).toMatchObject({ status: "UNANSWERED", nota: null, anuncioId: "3D-VASO", texto: "Tem na cor preta?" });
    expect(await prisma.perguntaMarketplace.findFirst({ where: { externoId: "q0" } })).toMatchObject({ status: "ANSWERED", resposta: "15 cm" });
    await atend.responderAvaliacao(q1.id, "Temos sim!", "Luiz", { transporte: f.transporte });
    expect(f.perguntas[0].answer?.message).toBe("Temos sim!");
    expect(await prisma.perguntaMarketplace.findUniqueOrThrow({ where: { id: q1.id } })).toMatchObject({ status: "ANSWERED", respondidaPor: "Luiz" });
  });

  it("atendimento esperando o vendedor marca o pedido; a mensagem vai para o protocolo aberto; reembolso autorizado propõe a devolução", async () => {
    const f = magaluFalsa();
    await conectar(f);
    f.pedidos.set("MGL-7", pedido("MGL-7"));
    await motor.sincronizar("MAGALU", { transporte: f.transporte, agora: new Date("2026-12-06T12:00:00Z") });
    const p = await prisma.pedidoMarketplace.findFirstOrThrow({ where: { canal: "MAGALU", externoId: "MGL-7" } });
    expect(p.vendaId).toBeTruthy();
    const t = { id: "tk-1", protocol: "PROT-1", closed: false, status: "waiting_seller", type: "exchange", reason: "defective_product", order: [{ code: "MGL-7", id: "uuid-MGL-7" }], created_at: "2026-12-08T10:00:00Z", updated_at: "2026-12-08T10:00:00Z" };
    f.tickets.push(t);
    await atend.sincronizarAtendimento("MAGALU", { transporte: f.transporte, agora: new Date("2026-12-09T12:00:00Z") });
    expect((await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { id: p.id } })).mensagensNaoLidas).toBe(1);
    const dev = await prisma.reclamacaoMarketplace.findFirstOrThrow({ where: { canal: "MAGALU", externoId: "PROT-1" } });
    expect(dev).toMatchObject({ pedidoExterno: "MGL-7", status: "opened", motivo: "produto com defeito", beneficiado: null });

    await atend.enviarMensagem(p.id, "Vamos trocar, pode mandar de volta.", { transporte: f.transporte });
    expect(f.mensagens[0]).toMatchObject({ ticket: "tk-1", corpo: { message: "Vamos trocar, pode mandar de volta.", destination: "customer" } });
    expect((await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { id: p.id } })).mensagensNaoLidas).toBe(0);

    t.status = "refund_authorized";
    t.updated_at = "2026-12-10T10:00:00Z";
    await atend.sincronizarAtendimento("MAGALU", { transporte: f.transporte, agora: new Date("2026-12-10T12:00:00Z") });
    const dev2 = await prisma.reclamacaoMarketplace.findUniqueOrThrow({ where: { id: dev.id } });
    expect(dev2.beneficiado).toBe("complainant");
    const pr = await atend.previaDevolucao(dev.id);
    expect(pr).toMatchObject({ pode: true, modo: "CANCELAR" });

    // sem protocolo aberto, a Magalu não deixa mandar mensagem
    t.closed = true;
    await expect(atend.enviarMensagem(p.id, "Oi", { transporte: f.transporte })).rejects.toThrow(/não tem atendimento aberto/);
  });
});
