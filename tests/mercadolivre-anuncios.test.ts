import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;
process.env.CHAVE_SEGREDOS ??= "chave-de-teste-do-mercado-livre-123";

const { prisma } = await import("@/lib/db");
const est = await import("@/lib/estoque/estoque");
const ml = await import("@/lib/marketplaces/mercadolivre");
const anuncios = await import("@/lib/marketplaces/anunciosML");
const custos = await import("@/lib/marketplaces/custosML");
const publicar = await import("@/lib/marketplaces/publicarML");
const { calcularCustos } = await import("@/lib/marketplaces/custosCalc");
const { classificarAnuncio } = await import("@/lib/marketplaces/tipos");
type ItemML = import("@/lib/marketplaces/anunciosML").ItemML;

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

/** Mercado Livre de mentira para anúncios: tarifa, frete, categorias, fotos, publicação, visitas e catálogo. */
function mlFalso() {
  const itens = new Map<string, ItemML>();
  const chamadas: { metodo: string; caminho: string; corpo: unknown }[] = [];
  let proximo = 900;
  const transporte = async (metodo: string, url: string, headers: Record<string, string>, corpo: string | FormData | null) => {
    const u = new globalThis.URL(url);
    chamadas.push({ metodo, caminho: u.pathname + u.search, corpo: typeof corpo === "string" && corpo.startsWith("{") ? JSON.parse(corpo) : corpo });
    const ok = (x: unknown, status = 200) => ({ status, corpo: JSON.stringify(x) });
    if (u.pathname === "/oauth/token") return ok({ access_token: "APP_USR-1", refresh_token: "TG-r", expires_in: 21600, user_id: 123456 });
    if (u.pathname === "/users/me") return ok({ id: 123456, nickname: "MXTECH_LOJA", tags: ["normal"] });
    if (u.pathname === "/sites/MLB/listing_prices") {
      const preco = Number(u.searchParams.get("price"));
      const pct = u.searchParams.get("listing_type_id") === "gold_pro" ? 16 : 11;
      const fixa = preco < 79 ? 6.5 : 0;
      return ok([{ listing_type_id: u.searchParams.get("listing_type_id"), sale_fee_amount: Math.round((preco * pct + fixa * 100)) / 100, sale_fee_details: { percentage_fee: pct } }]);
    }
    if (/^\/users\/123456\/shipping_options\/free$/.test(u.pathname)) return ok({ coverage: { all_country: { list_cost: 22.9 } } });
    if (u.pathname === "/sites/MLB/domain_discovery/search") return ok([{ category_id: "MLB1234", category_name: "Nobreaks", domain_name: "Informática" }]);
    if (u.pathname === "/categories/MLB1234/attributes") return ok([
      { id: "BRAND", name: "Marca", value_type: "string", tags: { required: true } },
      { id: "MODEL", name: "Modelo", value_type: "string", tags: { required: true } },
      { id: "GTIN", name: "Código universal", value_type: "string", tags: { conditional_required: true } },
      { id: "VOLTAGE", name: "Voltagem", value_type: "list", tags: { required: true }, values: [{ id: "1", name: "Bivolt" }, { id: "2", name: "110V" }] },
      { id: "COLOR", name: "Cor", value_type: "string", tags: {} },
    ]);
    if (u.pathname === "/pictures/items/upload" && metodo === "POST") return ok({ id: `PIC-${proximo++}` }, 201);
    if (u.pathname === "/items" && metodo === "POST") {
      const b = JSON.parse(corpo as string);
      const id = `MLB${proximo++}`;
      const it: ItemML = { id, title: b.title ?? b.family_name, price: b.price, status: "active", available_quantity: b.available_quantity, sold_quantity: 0, listing_type_id: b.listing_type_id, category_id: b.category_id, permalink: `https://produto.mercadolivre.com.br/${id}`, catalog_listing: false, seller_custom_field: null, attributes: b.attributes };
      itens.set(id, it);
      return ok(it, 201);
    }
    let m = /^\/items\/(MLB\d+)\/description$/.exec(u.pathname);
    if (m) return ok({ ok: true }, 201);
    m = /^\/items\/(MLB\d+)$/.exec(u.pathname);
    if (m && metodo === "PUT") {
      const b = JSON.parse(corpo as string);
      const it = itens.get(m[1])!;
      Object.assign(it, b.price != null ? { price: b.price } : {}, b.available_quantity != null ? { available_quantity: b.available_quantity } : {}, b.status ? { status: b.status } : {});
      return ok(it);
    }
    if (u.pathname === "/users/123456/items/search") return ok({ results: [...itens.keys()], scroll_id: null });
    if (u.pathname === "/items") return ok((u.searchParams.get("ids") ?? "").split(",").filter((i) => itens.has(i)).map((i) => ({ code: 200, body: itens.get(i) })));
    m = /^\/items\/(MLB\d+)\/visits\/time_window$/.exec(u.pathname);
    if (m) {
      const hoje = Date.now();
      const results = Array.from({ length: 30 }, (_, d) => ({ date: new Date(hoje - d * 86400_000).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }) + "T00:00:00Z", total: d < 7 ? 20 : 10 }));
      return ok({ total_visits: results.reduce((s, x) => s + x.total, 0), results });
    }
    m = /^\/items\/(MLB\d+)\/price_to_win$/.exec(u.pathname);
    if (m) return ok({ status: "competing", price_to_win: 1150, winner: { item_id: "MLB999", price: 1149 } });
    return { status: 404, corpo: "{}" };
  };
  return { itens, chamadas, transporte };
}

let prod = "";
beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "AnuncioMetrica","PedidoMarketplace","AnuncioMarketplace","IntegracaoMarketplace","Anexo","Reserva","MovimentoEstoque","Saldo","Produto","Local","Deposito","Sequencia" CASCADE`);
  const dep = await prisma.deposito.create({ data: { nome: "Loja" } });
  const loc = (await prisma.local.create({ data: { depositoId: dep.id, codigo: "A-01" } })).id;
  prod = (await prisma.produto.create({ data: { codigo: "NB1500", nome: "Nobreak 1500VA bivolt", precoVenda: 1240, custo: 800, gtin: "7891234567895", localPadraoId: loc, peso: 9, altura: 0.25, largura: 0.15, comprimento: 0.4 } })).id;
  await prisma.$transaction((tx) => est.entrada(tx, { produtoId: prod, localId: loc, quantidade: 5, origemTipo: "IMPLANTACAO" }));
  await prisma.anexo.create({ data: { entidade: "FOTO_PRODUTO", entidadeId: prod, nome: "foto.jpg", tipo: "image/jpeg", tamanho: 3, dados: Buffer.from([1, 2, 3]) } });
  await ml.salvarConfigML({
    ativo: true, clientId: "1234567890123456", clientSecret: "segredo-do-app", redirectUri: "https://erp.mxtech.inf.br/api/mercadolivre/callback",
    empresaId: "", contaBancariaId: "", situacaoVendaId: "", formaPagamentoId: "", canalVenda: "Mercado Livre", importarDesde: "2026-11-01", cancelarAuto: true, sincronizarAuto: true,
    impostoPct: "6", embalagemCusto: "5", outrosCustosPct: "0", margemMinimaPct: "10", tipoAnuncioPadrao: "gold_special", sincronizarEstoque: true,
  });
});

async function conectar(f: ReturnType<typeof mlFalso>) {
  const link = await ml.linkAutorizacaoML();
  const state = new globalThis.URL(link).searchParams.get("state");
  await ml.conectarML(`https://x.com/cb?code=TG-bom&state=${state}`, { transporte: f.transporte });
}

describe("custos do anúncio", () => {
  it("conta: tarifa (% + fixa), frete, imposto, embalagem e custo; margem e o que cai na conta", () => {
    const c = calcularCustos({ preco: 100, custo: 40, tarifaPct: 11, tarifaFixa: 0, frete: 20, impostoPct: 6, embalagem: 5, outrosPct: 0 });
    expect(c).toMatchObject({ tarifa: 11, imposto: 6, totalCustos: 82, lucro: 18, margemPct: 18, recebe: 69 });
  });

  it("pela API: abaixo de R$ 79 o vendedor não paga frete e tem custo fixo; acima paga o frete; preço para a margem", async () => {
    const f = mlFalso();
    await conectar(f);
    const c = await ml.ClienteML.criar({ transporte: f.transporte });
    const barato = await custos.simularPreco(c, { preco: 50, custo: 20, tipo: "gold_special", medidas: null });
    expect(barato).toMatchObject({ frete: 0, tarifaPct: 11, tarifaFixa: 6.5, tarifa: 12, imposto: 3, embalagem: 5, impostoOrigem: "configuração do Mercado Livre" });
    const caro = await custos.simularPreco(c, { preco: 1240, custo: 800, tipo: "gold_special", medidas: custos.medidasDoProduto({ peso: 9, pesoBruto: null, altura: 0.25, largura: 0.15, comprimento: 0.4 }) });
    expect(caro.frete).toBe(22.9);
    expect(f.chamadas.some((x) => x.caminho.includes("dimensions=25x15x40%2C9000"))).toBe(true);
    const m = await custos.precoParaMargem(c, { custo: 800, margemPct: 20, tipo: "gold_special", medidas: null, precoInicial: 1000, itemId: "MLB1" });
    expect(m.simulacao.margemPct).toBeGreaterThanOrEqual(20);
    expect(m.preco % 1).toBeCloseTo(0.9, 5);
  });
});

describe("classificação ganhando/perdendo", () => {
  const base = { status: "active", catalogoStatus: null, precoVencedor: null, precoParaGanhar: null, visitas30: 300, visitas7: 70, visitasAnt7: 70, vendas30: 10, vendas7: 3, vendasAnt7: 3, margemPct: 15, margemMinima: 10 };
  it("na ordem: pausado, prejuízo, catálogo perdido, sem vendas, tendência", () => {
    expect(classificarAnuncio({ ...base, status: "paused" }).desempenho).toBe("PAUSADO");
    expect(classificarAnuncio({ ...base, margemPct: -2 }).desempenho).toBe("PREJUIZO");
    const cat = classificarAnuncio({ ...base, catalogoStatus: "competing", precoVencedor: 1149, precoParaGanhar: 1150 });
    expect(cat.desempenho).toBe("PERDENDO");
    expect(cat.motivo).toContain("1.150,00");
    expect(classificarAnuncio({ ...base, vendas30: 0, vendas7: 0, vendasAnt7: 0 }).desempenho).toBe("SEM_VENDAS");
    expect(classificarAnuncio({ ...base, vendas7: 5 }).desempenho).toBe("GANHANDO");
    expect(classificarAnuncio({ ...base, vendas7: 1 }).desempenho).toBe("PERDENDO");
    expect(classificarAnuncio(base).desempenho).toBe("ESTAVEL");
    expect(classificarAnuncio({ ...base, margemPct: 5 }).motivo).toContain("abaixo da mínima");
  });
});

describe("publicação, estoque e análise", () => {
  it("publica o produto com SKU, GTIN, atributos e foto; recusa sem atributo obrigatório; nasce ligado ao produto", async () => {
    const f = mlFalso();
    await conectar(f);
    const dados = { produtoId: prod, titulo: "Nobreak 1500VA bivolt", categoriaId: "MLB1234", tipo: "gold_special", preco: 1240, quantidade: 5, condicao: "new" as const, garantia: "90 dias", descricao: "Nobreak", atributos: { BRAND: "SMS" } as Record<string, string> };
    await expect(publicar.publicarProdutoML(dados, { transporte: f.transporte })).rejects.toThrow(/Falta preencher: Modelo, Voltagem/);
    const a = await publicar.publicarProdutoML({ ...dados, atributos: { BRAND: "SMS", MODEL: "Station II", VOLTAGE: "Bivolt" } }, { transporte: f.transporte });
    expect(a).toMatchObject({ produtoId: prod, publicadoPeloErp: true, status: "active", estoqueEnviado: 5 });
    const post = f.chamadas.find((x) => x.metodo === "POST" && x.caminho === "/items")!.corpo as Record<string, unknown>;
    expect(post).toMatchObject({ title: "Nobreak 1500VA bivolt", price: 1240, available_quantity: 5, listing_type_id: "gold_special", pictures: [{ id: "PIC-900" }], shipping: { free_shipping: true } });
    expect(post.attributes).toEqual(expect.arrayContaining([{ id: "SELLER_SKU", value_name: "NB1500" }, { id: "GTIN", value_name: "7891234567895" }, { id: "VOLTAGE", value_id: "1" }, { id: "MODEL", value_name: "Station II" }]));
    // não publica duas vezes
    await expect(publicar.publicarProdutoML({ ...dados, atributos: { BRAND: "SMS", MODEL: "X", VOLTAGE: "1" } }, { transporte: f.transporte })).rejects.toThrow(/já tem anúncio/);
  });

  it("lote: sem dado obrigatório no cadastro fica de fora com o motivo", async () => {
    const f = mlFalso();
    await conectar(f);
    const r = await publicar.publicarAutomaticoML(prod, { transporte: f.transporte });
    expect(r.ok).toBe(false);
    expect(r.mensagem).toMatch(/NB1500: Falta preencher: Marca, Modelo, Voltagem/);
  });

  it("envia o estoque disponível só quando muda; analisa visitas, catálogo e margem", async () => {
    const f = mlFalso();
    await conectar(f);
    const a = await publicar.publicarProdutoML({ produtoId: prod, titulo: "Nobreak", categoriaId: "MLB1234", tipo: "gold_special", preco: 1240, quantidade: 5, condicao: "new", garantia: "", descricao: "", atributos: { BRAND: "SMS", MODEL: "S", VOLTAGE: "Bivolt" } }, { transporte: f.transporte });
    expect(await anuncios.sincronizarEstoqueML({ transporte: f.transporte })).toMatchObject({ conferidos: 1, enviados: 0 });
    // saiu uma unidade no MXERP
    const loc = (await prisma.local.findFirstOrThrow()).id;
    await prisma.$transaction((tx) => est.saida(tx, { produtoId: prod, localId: loc, quantidade: 1, origemTipo: "AJUSTE" }));
    expect(await anuncios.sincronizarEstoqueML({ transporte: f.transporte })).toMatchObject({ enviados: 1 });
    expect(f.itens.get(a.anuncioId)!.available_quantity).toBe(4);

    await prisma.anuncioMarketplace.update({ where: { id: a.id }, data: { catalogo: true } });
    f.itens.get(a.anuncioId)!.catalog_listing = true;
    const r = await anuncios.analisarAnunciosML({ transporte: f.transporte });
    expect(r).toMatchObject({ anuncios: 1, perdendo: 1, erros: [] });
    const depois = await prisma.anuncioMarketplace.findUniqueOrThrow({ where: { id: a.id } });
    expect(depois).toMatchObject({ visitas30: 370, visitas7: 140, visitasAnt7: 70, vendas30: 0, catalogoStatus: "competing", desempenho: "PERDENDO" });
    expect(Number(depois.precoParaGanhar)).toBe(1150);
    expect(Number(depois.tarifaVenda)).toBe(136.4);
    expect(await prisma.anuncioMetrica.count({ where: { anuncioRefId: a.id } })).toBe(30);

    // usar o preço para ganhar
    await anuncios.alterarAnuncioML(a.id, { preco: 1150 }, { transporte: f.transporte });
    expect(f.itens.get(a.anuncioId)!.price).toBe(1150);
  });
});
