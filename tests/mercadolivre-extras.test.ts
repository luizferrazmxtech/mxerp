import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;
process.env.CHAVE_SEGREDOS ??= "chave-de-teste-do-mercado-livre-123";

const { prisma } = await import("@/lib/db");
const est = await import("@/lib/estoque/estoque");
const ml = await import("@/lib/marketplaces/mercadolivre");
const anuncios = await import("@/lib/marketplaces/anunciosML");
const atendimento = await import("@/lib/marketplaces/atendimentoML");
const extras = await import("@/lib/marketplaces/extrasML");
const zap = await import("@/lib/whatsapp/mxchat");
type PedidoML = import("@/lib/marketplaces/mercadolivre").PedidoML;
type PagamentoMP = import("@/lib/marketplaces/mercadolivre").PagamentoMP;
type Envio = import("@/lib/whatsapp/mxchat").EnvioMxchat;

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

const pedido = (id: string, m: Partial<PedidoML> = {}): PedidoML => ({
  id, status: "paid", date_created: "2026-11-20T10:00:00.000-03:00", date_closed: "2026-11-20T10:01:00.000-03:00", total_amount: 1200, paid_amount: 1200,
  order_items: [{ item: { id: "MLB111", title: "Nobreak 1500VA bivolt", seller_sku: "NB1500" }, quantity: 1, unit_price: 1200, sale_fee: 168 }],
  payments: [{ id: `9${id}`, status: "approved", transaction_amount: 1200, total_paid_amount: 1230, shipping_cost: 30 }],
  buyer: { id: 77, nickname: "MARIASOUZA", first_name: "Maria", last_name: "Souza" }, ...m,
});
const pagamento = (id: string, m: Partial<PagamentoMP> = {}): PagamentoMP => ({
  id, status: "approved", transaction_amount: 1200, date_approved: "2026-11-20T10:01:00.000-03:00",
  money_release_date: "2026-12-05T10:00:00.000-03:00", money_release_status: "pending",
  transaction_details: { net_received_amount: 1001.4 }, fee_details: [{ type: "ml_fee", amount: 168, fee_payer: "collector" }, { type: "mercadopago_fee", amount: 30.6, fee_payer: "collector" }], ...m,
});

type Json = Record<string, unknown>;

/** Mercado Livre de mentira: pedidos, anúncio de catálogo, perguntas, mensagens, reclamações, Ads, promoções e reputação. */
function mlFalso() {
  const pedidos = new Map<string, PedidoML>();
  const pagamentos = new Map<string, PagamentoMP>();
  const item: Json = { id: "MLB111", title: "Nobreak 1500VA bivolt", price: 1240, status: "active", available_quantity: 4, sold_quantity: 3, listing_type_id: "gold_special", category_id: "MLB1234", permalink: "https://produto.mercadolivre.com.br/MLB111", catalog_listing: true, seller_custom_field: "NB1500", shipping: { free_shipping: true } };
  const perguntas: Json[] = [];
  const naoLidas: Json[] = [];
  const conversa: Json[] = [];
  const reclamacoes: Json[] = [];
  const ads = { ligado: true, custo: 60 };
  const promos = { lista: [] as Json[], itens: {} as Record<string, Json[]> };
  const catalogo: Json = { status: "competing", price_to_win: 1150, winner: { item_id: "MLB999", price: 1149 } };
  const chamadas: { metodo: string; caminho: string; corpo: unknown; headers: Record<string, string> }[] = [];
  const transporte = async (metodo: string, url: string, headers: Record<string, string>, corpo: string | FormData | null) => {
    const u = new globalThis.URL(url);
    chamadas.push({ metodo, caminho: u.pathname + u.search, corpo: typeof corpo === "string" && corpo.startsWith("{") ? JSON.parse(corpo) : corpo, headers });
    const ok = (x: unknown, status = 200) => ({ status, corpo: JSON.stringify(x) });
    if (u.pathname === "/oauth/token") return ok({ access_token: "APP_USR-1", refresh_token: "TG-r", expires_in: 21600, user_id: 123456 });
    if (u.pathname === "/users/me") return ok({ id: 123456, nickname: "MXTECH_LOJA", tags: ["normal"] });
    if (u.pathname === "/users/123456") return ok({
      id: 123456, nickname: "MXTECH_LOJA",
      seller_reputation: { level_id: "5_green", power_seller_status: "gold", transactions: { total: 510, completed: 500, canceled: 10, period: "historic", ratings: { positive: 0.97, neutral: 0.02, negative: 0.01 } },
        metrics: { sales: { period: "60 days", completed: 120 }, claims: { period: "60 days", rate: 0.0083, value: 1 }, delayed_handling_time: { period: "60 days", rate: 0.025, value: 3 }, cancellations: { period: "60 days", rate: 0, value: 0 } } },
    });
    // pedidos e pagamentos
    if (u.pathname === "/orders/search") return ok({ results: [...pedidos.values()], paging: { total: pedidos.size } });
    let m = /^\/orders\/(\d+)\/billing_info$/.exec(u.pathname);
    if (m) return ok({ billing_info: { doc_type: "CPF", doc_number: "52998224725", additional_info: [{ type: "FIRST_NAME", value: "Maria" }, { type: "LAST_NAME", value: "Souza" }] } });
    m = /^\/orders\/(\d+)$/.exec(u.pathname);
    if (m) return pedidos.has(m[1]) ? ok(pedidos.get(m[1])) : { status: 404, corpo: "{}" };
    m = /^\/v1\/payments\/(\d+)$/.exec(u.pathname);
    if (m && u.host === "api.mercadopago.com") return pagamentos.has(m[1]) ? ok(pagamentos.get(m[1])) : { status: 404, corpo: "{}" };
    // anúncios
    if (u.pathname === "/sites/MLB/listing_prices") {
      const preco = Number(u.searchParams.get("price"));
      return ok([{ listing_type_id: u.searchParams.get("listing_type_id"), sale_fee_amount: Math.round(preco * 11) / 100, sale_fee_details: { percentage_fee: 11 } }]);
    }
    if (u.pathname === "/users/123456/shipping_options/free") return ok({ coverage: { all_country: { list_cost: 22.9 } } });
    if (u.pathname === "/users/123456/items/search") return ok({ results: ["MLB111"], scroll_id: null });
    if (u.pathname === "/items" && metodo === "GET") return ok([{ code: 200, body: item }]);
    if (u.pathname === "/items/MLB111" && metodo === "PUT") { const b = JSON.parse(corpo as string); if (b.price != null) item.price = b.price; return ok(item); }
    if (u.pathname === "/items/MLB111/visits/time_window") return ok({ total_visits: 300, results: [] });
    if (u.pathname === "/items/MLB111/price_to_win") return ok(catalogo);
    // perguntas
    if (u.pathname === "/questions/search") return ok({ questions: perguntas.filter((q) => q.status === "UNANSWERED") });
    m = /^\/questions\/(\d+)$/.exec(u.pathname);
    if (m) { const q = perguntas.find((x) => String(x.id) === m![1]); return q ? ok(q) : { status: 404, corpo: "{}" }; }
    if (u.pathname === "/answers" && metodo === "POST") {
      const b = JSON.parse(corpo as string);
      const q = perguntas.find((x) => x.id === b.question_id)!;
      Object.assign(q, { status: "ANSWERED", answer: { text: b.text, date_created: new Date().toISOString() } });
      return ok(q, 201);
    }
    // mensagens pós-venda
    if (u.pathname === "/messages/unread") return ok({ results: naoLidas });
    m = /^\/messages\/packs\/(\d+)\/sellers\/123456$/.exec(u.pathname);
    if (m && metodo === "GET") return ok({ messages: conversa, conversation_status: { status: "active" } });
    if (m && metodo === "POST") { const b = JSON.parse(corpo as string); conversa.push({ id: `m${conversa.length + 1}`, from: b.from, to: b.to, text: b.text, message_date: { created: new Date().toISOString() } }); return ok({ ok: true }, 201); }
    // reclamações
    if (u.pathname === "/post-purchase/v1/claims/search") return ok({ data: reclamacoes.filter((c) => c.status === u.searchParams.get("status")) });
    // Mercado Ads
    if (u.pathname === "/advertising/advertisers") return ads.ligado ? ok({ advertisers: [{ advertiser_id: 555, site_id: "MLB" }] }) : { status: 404, corpo: "{}" };
    if (u.pathname === "/advertising/advertisers/555/product_ads/items") return ok({ paging: { total: 1 }, results: [{ item_id: "MLB111", metrics: { clicks: 40, cost: ads.custo, acos: 5, direct_amount: 1200, units_quantity: 1 } }] });
    // promoções
    if (u.pathname === "/seller-promotions/users/123456") return ok({ results: promos.lista });
    m = /^\/seller-promotions\/promotions\/([\w-]+)\/items$/.exec(u.pathname);
    if (m) return ok({ results: (promos.itens[m[1]] ?? []).filter((i) => i.status === u.searchParams.get("status")) });
    if (u.pathname === "/seller-promotions/items/MLB111" && metodo === "POST") {
      const b = JSON.parse(corpo as string);
      const it = promos.itens[b.promotion_id].find((i) => i.id === "MLB111")!;
      Object.assign(it, { status: "started", price: b.deal_price ?? it.price });
      return ok({ price: it.price }, 201);
    }
    if (u.pathname === "/seller-promotions/items/MLB111" && metodo === "DELETE") {
      const it = promos.itens[u.searchParams.get("promotion_id")!].find((i) => i.id === "MLB111")!;
      it.status = "candidate";
      return { status: 200, corpo: "" };
    }
    return { status: 404, corpo: "{}" };
  };
  return { pedidos, pagamentos, item, perguntas, naoLidas, conversa, reclamacoes, ads, promos, catalogo, chamadas, transporte };
}

const caixa = () => { const enviados: Envio[] = []; return { enviados, transporte: async (e: Envio) => { enviados.push(e); } }; };

let prod = "", loc = "", usuario = { id: "", nome: "" };
const iso = (d: Date) => d.toISOString().slice(0, 10);
const fisico = async () => (await prisma.$transaction((tx) => est.resumoProduto(tx, prod))).fisico;

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "PromocaoMarketplace","ReclamacaoMarketplace","PerguntaMarketplace","AnuncioMetrica","PedidoMarketplace","AnuncioMarketplace","IntegracaoMarketplace","MensagemWhatsapp","Devolucao","Lancamento","VendaItem","Venda","Reserva","MovimentoEstoque","Saldo","Produto","Local","Deposito","Pessoa","Sequencia" CASCADE`);
  await prisma.usuario.deleteMany({ where: { email: "ml-extras@x.test" } });
  usuario = await prisma.usuario.create({ data: { nome: "Luiz", email: "ml-extras@x.test", senhaHash: "x", papel: "ADMIN" }, select: { id: true, nome: true } });
  await prisma.situacaoVendaConfig.updateMany({ data: { bloqueados: [], permiteEdicao: true } });
  const dep = await prisma.deposito.create({ data: { nome: "Loja" } });
  loc = (await prisma.local.create({ data: { depositoId: dep.id, codigo: "A-01" } })).id;
  prod = (await prisma.produto.create({ data: { codigo: "NB1500", nome: "Nobreak 1500VA", precoVenda: 1240, custo: 800, localPadraoId: loc } })).id;
  await prisma.$transaction((tx) => est.entrada(tx, { produtoId: prod, localId: loc, quantidade: 5, origemTipo: "IMPLANTACAO" }));
  await zap.salvarConfigWhatsapp({ ativo: true, url: "", token: "segredo-do-mxchat", salvarNoTicket: true, convidarAreaCliente: true });
  await ml.salvarConfigML({
    ativo: true, clientId: "1234567890123456", clientSecret: "segredo-do-app", redirectUri: "https://erp.mxtech.inf.br/api/mercadolivre/callback",
    empresaId: "", contaBancariaId: "", situacaoVendaId: "", formaPagamentoId: "", canalVenda: "Mercado Livre", importarDesde: "2026-11-01", cancelarAuto: true, sincronizarAuto: true,
    impostoPct: "6", embalagemCusto: "5", outrosCustosPct: "0", margemMinimaPct: "10", tipoAnuncioPadrao: "gold_special", sincronizarEstoque: false,
    avisoNumeros: "(11) 98765-4321, 11 91234-5678", avisoAtendimento: true, avisoDiario: true,
  });
});

async function conectar(f: ReturnType<typeof mlFalso>) {
  const link = await ml.linkAutorizacaoML();
  const state = new globalThis.URL(link).searchParams.get("state");
  await ml.conectarML(`https://x.com/cb?code=TG-bom&state=${state}`, { transporte: f.transporte });
}

/** Uma venda do Mercado Livre já no MXERP (pedido 2000001), liberada ou não. */
async function comVenda(f: ReturnType<typeof mlFalso>, liberada: boolean) {
  f.pedidos.set("2000001", pedido("2000001"));
  f.pagamentos.set("92000001", pagamento("92000001", liberada ? { money_release_status: "released" } : {}));
  await ml.sincronizarMercadoLivre({ transporte: f.transporte, agora: new Date(liberada ? "2026-12-05T15:00:00Z" : "2026-11-21T12:00:00Z") });
  return prisma.pedidoMarketplace.findFirstOrThrow();
}

describe("configuração dos avisos", () => {
  it("guarda os números normalizados e recusa número inválido", async () => {
    const r = await prisma.integracaoMarketplace.findUniqueOrThrow({ where: { id: "MERCADO_LIVRE" } });
    expect(r.avisoNumeros).toHaveLength(2);
    expect(r.avisoNumeros[0]).toContain("11987654321");
    await expect(ml.salvarConfigML({
      ativo: true, clientId: "1234567890123456", redirectUri: "https://erp.mxtech.inf.br/api/mercadolivre/callback", empresaId: "", contaBancariaId: "", situacaoVendaId: "", formaPagamentoId: "",
      canalVenda: "Mercado Livre", importarDesde: "2026-11-01", cancelarAuto: true, sincronizarAuto: true, avisoNumeros: "123",
    })).rejects.toThrow(/Número de WhatsApp inválido/);
  });
});

describe("perguntas e mensagens", () => {
  it("pergunta nova entra, avisa no WhatsApp uma vez só e é respondida daqui", async () => {
    const f = mlFalso(), cx = caixa();
    await conectar(f);
    f.perguntas.push({ id: 5001, item_id: "MLB111", text: "Serve para computador gamer?", status: "UNANSWERED", date_created: "2026-12-10T10:00:00.000-03:00", from: { id: 77 } });
    const r1 = await atendimento.sincronizarAtendimentoML({ transporte: f.transporte, whatsapp: cx.transporte });
    expect(r1).toMatchObject({ perguntas: 1, avisos: 2, erros: [] });
    expect(cx.enviados).toHaveLength(2); // os dois números da configuração
    expect(cx.enviados[0].texto).toContain("Serve para computador gamer?");
    // de novo: a mesma pergunta não avisa outra vez
    expect(await atendimento.sincronizarAtendimentoML({ transporte: f.transporte, whatsapp: cx.transporte })).toMatchObject({ perguntas: 1, avisos: 0 });
    expect(cx.enviados).toHaveLength(2);

    const p = await prisma.perguntaMarketplace.findFirstOrThrow();
    await expect(atendimento.responderPerguntaML(p.id, "  ", "Luiz", { transporte: f.transporte })).rejects.toThrow(/Escreva a resposta/);
    await atendimento.responderPerguntaML(p.id, "Serve sim, até 900 W.", "Luiz", { transporte: f.transporte });
    expect(f.chamadas.find((x) => x.metodo === "POST" && x.caminho === "/answers")!.corpo).toEqual({ question_id: 5001, text: "Serve sim, até 900 W." });
    expect(await prisma.perguntaMarketplace.findFirstOrThrow()).toMatchObject({ status: "ANSWERED", resposta: "Serve sim, até 900 W.", respondidaPor: "Luiz" });
  });

  it("pergunta respondida lá no Mercado Livre sai da fila na sincronização seguinte", async () => {
    const f = mlFalso(), cx = caixa();
    await conectar(f);
    f.perguntas.push({ id: 5002, item_id: "MLB111", text: "Tem nota fiscal?", status: "UNANSWERED", date_created: "2026-12-10T10:00:00.000-03:00" });
    await atendimento.sincronizarAtendimentoML({ transporte: f.transporte, whatsapp: cx.transporte });
    Object.assign(f.perguntas[0], { status: "ANSWERED", answer: { text: "Sim, sempre.", date_created: "2026-12-10T11:00:00.000-03:00" } });
    await atendimento.sincronizarAtendimentoML({ transporte: f.transporte, whatsapp: cx.transporte });
    expect(await prisma.perguntaMarketplace.findFirstOrThrow()).toMatchObject({ status: "ANSWERED", resposta: "Sim, sempre.", respondidaPor: null });
  });

  it("mensagem pós-venda: conta as não lidas, avisa, mostra a conversa e responde (até 350 caracteres)", async () => {
    const f = mlFalso(), cx = caixa();
    await conectar(f);
    const p = await comVenda(f, false);
    f.naoLidas.push({ resource: "/packs/2000001/sellers/123456", count: 2 });
    f.conversa.push(
      { id: "m2", from: { user_id: 77 }, text: "E o código de rastreio?", message_date: { created: "2026-11-21T09:05:00.000-03:00" } },
      { id: "m1", from: { user_id: 77 }, text: { plain: "Bom dia, já enviaram?" }, message_date: { created: "2026-11-21T09:00:00.000-03:00" } },
    );
    expect(await atendimento.sincronizarAtendimentoML({ transporte: f.transporte, whatsapp: cx.transporte })).toMatchObject({ mensagens: 1, avisos: 2 });
    expect(cx.enviados[0].texto).toMatch(/pedido 2000001.*2 não lida/);
    expect((await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { id: p.id } })).mensagensNaoLidas).toBe(2);
    // mesma quantidade não lida: não avisa de novo
    expect(await atendimento.sincronizarAtendimentoML({ transporte: f.transporte, whatsapp: cx.transporte })).toMatchObject({ avisos: 0 });

    const c = await atendimento.conversaML(p.id, { transporte: f.transporte });
    expect(c.bloqueada).toBeNull();
    expect(c.mensagens.map((m) => [m.minha, m.texto])).toEqual([[false, "Bom dia, já enviaram?"], [false, "E o código de rastreio?"]]);
    expect((await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { id: p.id } })).mensagensNaoLidas).toBe(0);

    await expect(atendimento.enviarMensagemML(p.id, "x".repeat(351), "Luiz", { transporte: f.transporte })).rejects.toThrow(/350 caracteres/);
    await atendimento.enviarMensagemML(p.id, "Enviado hoje, o rastreio aparece na sua compra.", "Luiz", { transporte: f.transporte });
    const post = f.chamadas.find((x) => x.metodo === "POST" && x.caminho.startsWith("/messages/packs/2000001/sellers/123456"))!;
    expect(post.corpo).toEqual({ from: { user_id: 123456 }, to: { user_id: 77 }, text: "Enviado hoje, o rastreio aparece na sua compra." });
    expect((await atendimento.conversaML(p.id, { transporte: f.transporte })).mensagens.at(-1)).toMatchObject({ minha: true });
    expect(await prisma.vendaHistorico.count({ where: { vendaId: p.vendaId!, descricao: { contains: "Mensagem enviada ao comprador" } } })).toBe(1);
  });
});

describe("reclamações e devoluções (só com confirmação)", () => {
  const reclamacao = (m: Json = {}): Json => ({ id: 7001, type: "mediations", stage: "claim", status: "opened", resource: "order", resource_id: 2000001, reason_id: "PDD9939", date_created: "2026-12-08T10:00:00.000-03:00", last_updated: "2026-12-08T10:00:00.000-03:00", ...m });

  it("reclamação aberta só avisa; nada muda na venda até alguém confirmar", async () => {
    const f = mlFalso(), cx = caixa();
    await conectar(f);
    const p = await comVenda(f, true);
    f.reclamacoes.push(reclamacao());
    expect(await atendimento.sincronizarAtendimentoML({ transporte: f.transporte, whatsapp: cx.transporte })).toMatchObject({ reclamacoes: 1, avisos: 2 });
    expect(cx.enviados[0].texto).toContain("Produto diferente ou com defeito");
    const c = await prisma.reclamacaoMarketplace.findFirstOrThrow();
    expect(c).toMatchObject({ status: "opened", acao: "PENDENTE", pedidoExterno: "2000001" });
    expect(atendimento.reembolsoConfirmado(c)).toBe(false);
    expect(await prisma.venda.findUniqueOrThrow({ where: { id: p.vendaId! } })).toMatchObject({ situacao: "CONCLUIDA" });
    expect(await prisma.devolucao.count()).toBe(0);
    expect(await fisico()).toBe(4);
  });

  it("dinheiro já liberado: a confirmação lança a devolução, devolve o estoque e paga o estorno no Mercado Pago (tarifa como desconto)", async () => {
    const f = mlFalso(), cx = caixa();
    await conectar(f);
    const p = await comVenda(f, true);
    f.reclamacoes.push(reclamacao());
    await atendimento.sincronizarAtendimentoML({ transporte: f.transporte, whatsapp: cx.transporte });
    // o Mercado Livre fecha com reembolso ao comprador: avisa de novo e a prévia aparece
    Object.assign(f.reclamacoes[0], { status: "closed", resolution: { reason: "item_returned", benefited: ["complainant"] }, last_updated: "2026-12-10T10:00:00.000-03:00" });
    expect(await atendimento.sincronizarAtendimentoML({ transporte: f.transporte, whatsapp: cx.transporte })).toMatchObject({ avisos: 2 });
    expect(cx.enviados.at(-1)!.texto).toContain("confirme a devolução no MXERP");
    const c = await prisma.reclamacaoMarketplace.findFirstOrThrow();
    expect(atendimento.reembolsoConfirmado(c)).toBe(true);
    const pr = await atendimento.previaDevolucao(c.id);
    expect(pr).toMatchObject({ pode: true, modo: "DEVOLVER", total: 1200, liquido: 1001.4, tarifa: 198.6, itens: [{ nome: "Nobreak 1500VA", quantidade: 1 }] });
    // a prévia não lança nada
    expect(await prisma.devolucao.count()).toBe(0);
    expect(await fisico()).toBe(4);

    const r = await atendimento.devolverReclamacao(c.id, usuario);
    expect(r).toMatchObject({ modo: "DEVOLVER" });
    expect(await fisico()).toBe(5);
    const dev = await prisma.devolucao.findFirstOrThrow();
    const estorno = await prisma.lancamento.findFirstOrThrow({ where: { origemTipo: "DEVOLUCAO", origemId: dev.id }, include: { contaBancaria: true } });
    expect(Number(estorno.valor)).toBe(1200);
    expect(Number(estorno.desconto)).toBe(198.6);
    expect(Number(estorno.valorPago)).toBe(1001.4);
    expect(estorno.pagoEm).not.toBeNull();
    expect(estorno.contaBancaria?.nome).toBe("Mercado Pago");
    expect(await prisma.reclamacaoMarketplace.findFirstOrThrow()).toMatchObject({ acao: "DEVOLVIDA", acaoPor: "Luiz" });
    expect(await prisma.vendaHistorico.count({ where: { vendaId: p.vendaId!, usuarioNome: "Mercado Livre", descricao: { contains: "Reclamação 7001" } } })).toBe(1);
    // não devolve duas vezes
    await expect(atendimento.devolverReclamacao(c.id, usuario)).rejects.toThrow(/já foi tratada/);
    expect(await prisma.devolucao.count()).toBe(1);
  });

  it("dinheiro ainda não liberado: a confirmação cancela a venda, devolve o estoque e apaga a conta a receber", async () => {
    const f = mlFalso();
    await conectar(f);
    const p = await comVenda(f, false);
    f.reclamacoes.push(reclamacao({ status: "closed", resolution: { reason: "payment_refunded", benefited: ["complainant"] } }));
    await atendimento.sincronizarAtendimentoML({ transporte: f.transporte, whatsapp: caixa().transporte });
    const c = await prisma.reclamacaoMarketplace.findFirstOrThrow();
    expect(await atendimento.previaDevolucao(c.id)).toMatchObject({ pode: true, modo: "CANCELAR" });
    expect(await atendimento.devolverReclamacao(c.id, usuario)).toMatchObject({ modo: "CANCELAR" });
    expect(await prisma.venda.findUniqueOrThrow({ where: { id: p.vendaId! } })).toMatchObject({ situacao: "CANCELADA" });
    expect(await prisma.lancamento.count({ where: { origemTipo: "VENDA", origemId: p.vendaId! } })).toBe(0);
    expect(await fisico()).toBe(5);
    expect(await prisma.reclamacaoMarketplace.findFirstOrThrow()).toMatchObject({ acao: "CANCELADA" });
    expect(await atendimento.previaDevolucao(c.id)).toMatchObject({ pode: false });
  });

  it("dispensar: marca sem devolução e não mexe na venda", async () => {
    const f = mlFalso();
    await conectar(f);
    const p = await comVenda(f, true);
    f.reclamacoes.push(reclamacao({ status: "closed", resolution: { reason: "item_returned", benefited: ["complainant"] } }));
    await atendimento.sincronizarAtendimentoML({ transporte: f.transporte, whatsapp: caixa().transporte });
    const c = await prisma.reclamacaoMarketplace.findFirstOrThrow();
    await atendimento.dispensarReclamacao(c.id, "Luiz", "Comprador ficou com o produto");
    expect(await prisma.reclamacaoMarketplace.findFirstOrThrow()).toMatchObject({ acao: "DISPENSADA", acaoObs: "Comprador ficou com o produto" });
    expect(await prisma.venda.findUniqueOrThrow({ where: { id: p.vendaId! } })).toMatchObject({ situacao: "CONCLUIDA" });
    expect(await fisico()).toBe(4);
  });
});

describe("Mercado Ads e sugestão de preço", () => {
  const agora = new Date("2026-11-25T15:00:00Z");

  it("o gasto do Ads entra na margem; a sugestão só aparece se ganhar o catálogo sem passar do piso, e só muda com confirmação", async () => {
    const f = mlFalso();
    await conectar(f);
    await comVenda(f, false); // 1 unidade vendida em 20/11
    await anuncios.importarAnunciosML({ transporte: f.transporte });
    const c = await ml.ClienteML.criar({ transporte: f.transporte });

    // sem Ads: margem a 1.240 = 16,2%; a 1.150 (preço para ganhar) = 11,0% → sugere
    f.ads.ligado = false;
    expect(await extras.sincronizarAdsML(c, agora)).toMatchObject({ semAds: true });
    const r1 = await anuncios.analisarAnunciosML({ transporte: f.transporte, agora });
    expect(r1).toMatchObject({ anuncios: 1, sugestoes: 1, erros: [] });
    let a = await prisma.anuncioMarketplace.findFirstOrThrow({ where: { anuncioId: "MLB111" } });
    expect(a).toMatchObject({ vendas30: 1, catalogoStatus: "competing", desempenho: "PERDENDO" });
    expect(Number(a.precoSugerido)).toBe(1150);
    expect(Number(a.margemSugerida)).toBeCloseTo(11.01, 1);
    // nada mudou no Mercado Livre sozinho
    expect(f.item.price).toBe(1240);
    expect(f.chamadas.some((x) => x.metodo === "PUT")).toBe(false);

    // com Ads de R$ 60 em 30 dias para 1 venda: a 1.150 a margem cai para 5,8% → sem sugestão
    f.ads.ligado = true;
    expect(await extras.sincronizarAdsML(c, agora)).toMatchObject({ anuncios: 1, semAds: false });
    expect(f.chamadas.find((x) => x.caminho.startsWith("/advertising/advertisers?"))!.headers["Api-Version"]).toBe("1");
    a = await prisma.anuncioMarketplace.findFirstOrThrow({ where: { anuncioId: "MLB111" } });
    expect(Number(a.adsCusto30)).toBe(60);
    expect(a.adsCliques30).toBe(40);
    const r2 = await anuncios.analisarAnunciosML({ transporte: f.transporte, agora });
    expect(r2.sugestoes).toBe(0);
    a = await prisma.anuncioMarketplace.findFirstOrThrow({ where: { anuncioId: "MLB111" } });
    expect(a.precoSugerido).toBeNull();
    expect(a.sugestaoMotivo).toMatch(/abaixo do piso de 10%/);
    await expect(anuncios.aplicarSugestaoPreco(a.id, { transporte: f.transporte })).rejects.toThrow(/não tem sugestão/);

    // Ads mais barato (R$ 10): volta a caber no piso; aplicar é o que muda o preço
    f.ads.custo = 10;
    await extras.sincronizarAdsML(c, agora);
    expect((await anuncios.analisarAnunciosML({ transporte: f.transporte, agora })).sugestoes).toBe(1);
    a = await prisma.anuncioMarketplace.findFirstOrThrow({ where: { anuncioId: "MLB111" } });
    expect(Number(a.margemSugerida)).toBeCloseTo(10.14, 1);
    expect(await anuncios.aplicarSugestaoPreco(a.id, { transporte: f.transporte })).toBe(1150);
    expect(f.item.price).toBe(1150);
    a = await prisma.anuncioMarketplace.findFirstOrThrow({ where: { anuncioId: "MLB111" } });
    expect(a.precoSugerido).toBeNull();
    expect(Number(a.preco)).toBe(1150);
  });
});

describe("promoções, reputação e alerta diário", () => {
  it("promoção: mostra a margem no preço promocional e só entra ou sai quando mandam", async () => {
    const f = mlFalso();
    await conectar(f);
    await anuncios.importarAnunciosML({ transporte: f.transporte });
    f.promos.lista.push({ id: "P-MLB100", type: "DEAL", status: "started", name: "Semana do Consumidor", start_date: "2026-12-10T00:00:00Z", finish_date: "2026-12-20T00:00:00Z" });
    f.promos.itens["P-MLB100"] = [{ id: "MLB111", status: "candidate", original_price: 1240, suggested_discounted_price: 1000, min_discounted_price: 900, max_discounted_price: 1178 }];
    const c = await ml.ClienteML.criar({ transporte: f.transporte });
    expect(await extras.sincronizarPromocoesML(c)).toMatchObject({ promocoes: 1, itens: 1 });
    let p = await prisma.promocaoMarketplace.findFirstOrThrow();
    // a 1.000: tarifa 110 + frete 22,90 + imposto 60 + embalagem 5 + custo 800 = 997,90 → lucro 2,10 (0,2%)
    expect(p).toMatchObject({ tipo: "DEAL", nome: "Semana do Consumidor", status: "candidate" });
    expect(Number(p.precoPromo)).toBe(1000);
    expect(Number(p.lucro)).toBeCloseTo(2.1, 2);
    expect(Number(p.margemPct)).toBeCloseTo(0.21, 1);
    expect(f.chamadas.some((x) => x.metodo === "POST" && x.caminho.startsWith("/seller-promotions/items"))).toBe(false);

    // simulação para outro preço, antes de confirmar
    const s = await extras.simularPromocaoML(p.id, 1178, { transporte: f.transporte });
    expect(s!.margemPct).toBeCloseTo(12.7, 0);
    await expect(extras.participarPromocaoML(p.id, true, 800, { transporte: f.transporte })).rejects.toThrow(/preço mínimo/);
    await extras.participarPromocaoML(p.id, true, 1178, { transporte: f.transporte });
    expect(f.chamadas.find((x) => x.metodo === "POST" && x.caminho.startsWith("/seller-promotions/items/MLB111"))!.corpo).toEqual({ promotion_id: "P-MLB100", promotion_type: "DEAL", deal_price: 1178 });
    p = await prisma.promocaoMarketplace.findFirstOrThrow();
    expect(p.status).toBe("started");
    expect(Number(p.precoPromo)).toBe(1178);

    await extras.participarPromocaoML(p.id, false, null, { transporte: f.transporte });
    expect(f.chamadas.some((x) => x.metodo === "DELETE" && x.caminho.includes("promotion_id=P-MLB100"))).toBe(true);
    expect((await prisma.promocaoMarketplace.findFirstOrThrow()).status).toBe("candidate");

    // promoção que acabou some da lista
    f.promos.lista.length = 0;
    await extras.sincronizarPromocoesML(c);
    expect(await prisma.promocaoMarketplace.count()).toBe(0);
  });

  it("reputação: guarda o termômetro, a medalha e os indicadores", async () => {
    const f = mlFalso();
    await conectar(f);
    const r = await extras.sincronizarExtrasML({ transporte: f.transporte });
    expect(r.erros).toEqual([]);
    const i = await prisma.integracaoMarketplace.findUniqueOrThrow({ where: { id: "MERCADO_LIVRE" } });
    expect(i.reputacaoEm).not.toBeNull();
    expect(i.reputacao).toMatchObject({ level_id: "5_green", power_seller_status: "gold", metrics: { claims: { rate: 0.0083, value: 1 } } });
  });

  it("alerta diário: avisa o que piorou, uma vez por dia; desligado não manda", async () => {
    const f = mlFalso(), cx = caixa();
    await conectar(f);
    await anuncios.importarAnunciosML({ transporte: f.transporte });
    const agora = new Date("2026-12-12T11:00:00Z");
    const mudancas = [
      { anuncioId: "MLB111", titulo: "Nobreak 1500VA bivolt", tipo: "PREJUIZO" as const, detalhe: "margem -2,0% a R$ 990,00" },
      { anuncioId: "MLB111", titulo: "Nobreak 1500VA bivolt", tipo: "ESTOQUE" as const, detalhe: "zerou no Mercado Livre" },
    ];
    expect(await extras.alertaDiarioML(mudancas, { whatsapp: cx.transporte, agora })).toMatchObject({ enviado: 2 });
    expect(cx.enviados[0].texto).toMatch(/Viraram prejuízo \(1\)[\s\S]*Estoque zerado \(1\)/);
    expect(await extras.alertaDiarioML(mudancas, { whatsapp: cx.transporte, agora })).toMatchObject({ enviado: 0, motivo: "já enviado hoje" });
    expect(cx.enviados).toHaveLength(2);
    // dia seguinte sem novidade: silêncio
    expect(await extras.alertaDiarioML([], { whatsapp: cx.transporte, agora: new Date("2026-12-13T11:00:00Z") })).toMatchObject({ enviado: 0, motivo: "nada a avisar" });
    await prisma.integracaoMarketplace.update({ where: { id: "MERCADO_LIVRE" }, data: { avisoDiario: false } });
    expect(await extras.alertaDiarioML(mudancas, { whatsapp: cx.transporte, agora: new Date("2026-12-14T11:00:00Z") })).toMatchObject({ enviado: 0 });
    expect(cx.enviados).toHaveLength(2);
  });

  it("análise: anúncio que perdeu o catálogo ou zerou o estoque entra nas mudanças do dia", async () => {
    const f = mlFalso();
    await conectar(f);
    await anuncios.importarAnunciosML({ transporte: f.transporte });
    const agora = new Date("2026-12-12T11:00:00Z");
    f.catalogo.status = "winning";
    expect((await anuncios.analisarAnunciosML({ transporte: f.transporte, agora })).mudancas).toEqual([]);
    Object.assign(f.catalogo, { status: "competing" });
    f.item.available_quantity = 0;
    const r = await anuncios.analisarAnunciosML({ transporte: f.transporte, agora });
    expect(r.mudancas.map((m) => m.tipo).sort()).toEqual(["CATALOGO", "ESTOQUE"]);
  });
});
