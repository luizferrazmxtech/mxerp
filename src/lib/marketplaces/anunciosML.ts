import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { naLoja } from "@/lib/empresa/loja";
import { resumoProduto } from "@/lib/estoque/estoque";
import { ClienteML, MercadoLivreError, integracaoML, produtoPorSku, type DepsML, type PedidoML } from "./mercadolivre";
import { custoDoProduto, freteML, impostoPct, tarifaML } from "./custosML";
import { adsPorUnidade, calcularCustos } from "./custosCalc";
import type { Mudanca } from "./extrasML";
import { CANAL_ML, NAO_ENCERRADO, classificarAnuncio } from "./tipos";

/**
 * Anúncios do Mercado Livre no MXERP:
 *  - importarAnunciosML: traz todos os anúncios da conta (e as variações) e liga ao produto pelo SKU;
 *  - analisarAnunciosML: visitas (30 dias, dia a dia), vendas (pedidos), catálogo (price_to_win), tarifa e frete no preço atual,
 *    margem com o custo do produto e a classificação ganhando/perdendo (classificarAnuncio, em tipos.ts);
 *  - sincronizarEstoqueML: manda o disponível do MXERP para os anúncios ligados (só quando mudou);
 *  - alterarAnuncioML: preço e pausar/reativar, pela tela.
 * Tudo roda na empresa da integração (o estoque e os pedidos são dela).
 */

const D = (v: number) => new Prisma.Decimal(v.toFixed(2));
const arred = (v: number) => Math.round(v * 100) / 100;
const diaIso = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });

type AtributoML = { id: string; value_name?: string | null };
type VariacaoML = { id: number | string; price?: number; available_quantity?: number; sold_quantity?: number; seller_custom_field?: string | null; attributes?: AtributoML[]; attribute_combinations?: { name?: string; value_name?: string | null }[] };
export type ItemML = {
  id: string; title: string; price: number; status: string; available_quantity?: number; sold_quantity?: number; listing_type_id?: string;
  category_id?: string; permalink?: string; thumbnail?: string; secure_thumbnail?: string; catalog_listing?: boolean; health?: number | null;
  seller_custom_field?: string | null; attributes?: AtributoML[]; variations?: VariacaoML[];
  shipping?: { free_shipping?: boolean; logistic_type?: string };
};

const skuAtributo = (attrs?: AtributoML[]) => attrs?.find((a) => a.id === "SELLER_SKU")?.value_name?.trim() || null;

/** Busca os ids de todos os anúncios da conta (ativos, pausados e em revisão), página a página pelo scroll. */
async function idsDaConta(ml: ClienteML) {
  const ids: string[] = [];
  let scroll: string | null = null;
  for (let volta = 0; volta < 200; volta++) {
    const q: URLSearchParams = new URLSearchParams({ search_type: "scan", limit: "100", ...(scroll ? { scroll_id: scroll } : {}) });
    const r: { results: string[]; scroll_id?: string | null } = await ml.get(`/users/${ml.contaId}/items/search?${q}`);
    if (!r.results?.length) break;
    ids.push(...r.results);
    scroll = r.scroll_id ?? null;
    if (!scroll) break;
  }
  return ids;
}

/** Detalhe de até 20 anúncios por chamada. */
export async function itensML(ml: ClienteML, ids: string[]): Promise<ItemML[]> {
  const out: ItemML[] = [];
  for (let i = 0; i < ids.length; i += 20) {
    const r = await ml.get<{ code: number; body: ItemML }[]>(`/items?ids=${ids.slice(i, i + 20).join(",")}`);
    for (const x of r) if (x.code === 200 && x.body?.id) out.push(x.body);
  }
  return out;
}

/** Grava (ou atualiza) o anúncio e as variações; liga ao produto pelo SKU quando ainda não tem vínculo. */
export async function gravarItemML(item: ItemML, extra: Partial<Prisma.AnuncioMarketplaceUncheckedCreateInput> = {}) {
  const comum = {
    status: item.status, tipoAnuncio: item.listing_type_id ?? null, categoriaId: item.category_id ?? null, permalink: item.permalink ?? null,
    imagem: item.secure_thumbnail ?? item.thumbnail ?? null, catalogo: !!item.catalog_listing, saude: item.health != null ? new Prisma.Decimal(item.health) : null,
    freteGratis: item.shipping?.free_shipping ?? null, logistica: item.shipping?.logistic_type ?? null,
  };
  const linhas = item.variations?.length
    ? item.variations.map((v) => ({
      variacaoId: String(v.id), sku: v.seller_custom_field?.trim() || skuAtributo(v.attributes) || null, preco: v.price ?? item.price,
      estoque: v.available_quantity ?? 0, vendidos: v.sold_quantity ?? 0,
      titulo: `${item.title}${v.attribute_combinations?.length ? ` · ${v.attribute_combinations.map((a) => a.value_name).filter(Boolean).join(" / ")}` : ""}`,
    }))
    : [{ variacaoId: "", sku: item.seller_custom_field?.trim() || skuAtributo(item.attributes) || null, preco: item.price, estoque: item.available_quantity ?? 0, vendidos: item.sold_quantity ?? 0, titulo: item.title }];
  const gravados = [];
  for (const l of linhas) {
    const chave = { canal_anuncioId_variacaoId: { canal: CANAL_ML, anuncioId: item.id, variacaoId: l.variacaoId } };
    const atual = await prisma.anuncioMarketplace.findUnique({ where: chave, select: { produtoId: true } });
    const produtoId = atual?.produtoId ?? (l.sku ? await produtoPorSku(l.sku) : null);
    const dados = { ...comum, titulo: l.titulo, sku: l.sku, preco: D(l.preco), estoqueCanal: l.estoque, vendidosTotal: l.vendidos, produtoId, ...extra };
    gravados.push(await prisma.anuncioMarketplace.upsert({ where: chave, create: { canal: CANAL_ML, anuncioId: item.id, variacaoId: l.variacaoId, ...dados }, update: dados }));
  }
  return gravados;
}

export async function importarAnunciosML(deps: DepsML = {}) {
  const ml = await ClienteML.criar(deps);
  const ids = await idsDaConta(ml);
  const itens = await itensML(ml, ids);
  let n = 0, ligados = 0;
  for (const it of itens) for (const a of await gravarItemML(it)) { n++; if (a.produtoId) ligados++; }
  // anúncio que não veio mais na busca foi excluído no Mercado Livre
  const vistos = new Set(itens.map((i) => i.id));
  const sumiram = (await prisma.anuncioMarketplace.findMany({ where: { canal: CANAL_ML, ...NAO_ENCERRADO }, select: { id: true, anuncioId: true } })).filter((a) => a.anuncioId && !vistos.has(a.anuncioId) && a.anuncioId.startsWith("MLB"));
  if (itens.length && sumiram.length) await prisma.anuncioMarketplace.updateMany({ where: { id: { in: sumiram.map((a) => a.id) } }, data: { status: "closed" } });
  return { anuncios: n, ligados };
}

// ---------- análise

type Visitas = { total_visits?: number; results?: { date: string; total: number }[] };

/** Unidades vendidas por anúncio (e variação) por dia, dos pedidos pagos dos últimos 30 dias. */
async function vendasPorDia(desde: Date) {
  const pedidos = await prisma.pedidoMarketplace.findMany({
    where: { canal: CANAL_ML, dataPedido: { gte: desde }, etapa: { notIn: ["CANCELADO", "AGUARDANDO_PAGAMENTO"] } },
    select: { dataPedido: true, dados: true },
  });
  const m = new Map<string, Map<string, number>>(); // "anuncio|variacao" → dia → unidades
  for (const p of pedidos) {
    const dia = diaIso(p.dataPedido);
    for (const i of (p.dados as unknown as PedidoML).order_items ?? []) {
      const chave = `${i.item.id}|${i.item.variation_id != null ? String(i.item.variation_id) : ""}`;
      const porDia = m.get(chave) ?? new Map<string, number>();
      porDia.set(dia, (porDia.get(dia) ?? 0) + Number(i.quantity));
      m.set(chave, porDia);
    }
  }
  return m;
}

export type ResumoAnalise = { anuncios: number; ganhando: number; perdendo: number; sugestoes: number; erros: string[]; mudancas: Mudanca[] };

/**
 * Analisa os anúncios: visitas dia a dia (30 dias), vendas, catálogo, tarifa/frete no preço atual e margem.
 * `ids` limita a alguns anúncios (botão "Analisar" de uma linha); sem ele, todos os ativos e pausados.
 */
export async function analisarAnunciosML(deps: DepsML & { ids?: string[] } = {}): Promise<ResumoAnalise> {
  const r = await integracaoML();
  if (!r?.refreshTokenCifrado) throw new MercadoLivreError("O Mercado Livre não está conectado");
  return naLoja(r.empresaId, async () => {
    const ml = await ClienteML.criar(deps);
    const agora = deps.agora ?? new Date();
    const desde = new Date(agora.getTime() - 30 * 86400_000);
    if (!deps.ids) await prisma.integracaoMarketplace.update({ where: { id: CANAL_ML }, data: { ultimaAnaliseEm: agora, ultimaAnaliseMsg: "Analisando os anúncios…" } });
    const vendas = await vendasPorDia(desde);
    const imp = await impostoPct(r);
    const anuncios = await prisma.anuncioMarketplace.findMany({
      where: { canal: CANAL_ML, ...(deps.ids ? { id: { in: deps.ids } } : { status: { in: ["active", "paused"] } }) },
      orderBy: { anuncioId: "asc" },
    });
    // atualiza preço/estoque/situação antes de analisar
    const unicos = [...new Set(anuncios.map((a) => a.anuncioId))];
    const itens = new Map((await itensML(ml, unicos)).map((i) => [i.id, i]));
    for (const it of itens.values()) await gravarItemML(it);
    const res: ResumoAnalise = { anuncios: 0, ganhando: 0, perdendo: 0, sugestoes: 0, erros: [], mudancas: [] };
    const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    const visitasCache = new Map<string, Visitas>();
    const catalogoCache = new Map<string, { status?: string; price_to_win?: number | null; winner?: { price?: number } | null } | null>();
    for (const a0 of anuncios) {
      try {
        const a = await prisma.anuncioMarketplace.findUniqueOrThrow({ where: { id: a0.id } });
        const item = itens.get(a.anuncioId);
        // visitas: por anúncio (as variações dividem as mesmas visitas)
        if (!visitasCache.has(a.anuncioId)) {
          const v = await ml.chamar(`/items/${a.anuncioId}/visits/time_window?last=30&unit=day`);
          visitasCache.set(a.anuncioId, v.status === 200 ? (JSON.parse(v.corpo) as Visitas) : {});
        }
        const vis = visitasCache.get(a.anuncioId)!;
        const visDia = new Map((vis.results ?? []).map((x) => [x.date.slice(0, 10), Number(x.total ?? 0)]));
        const venDia = vendas.get(`${a.anuncioId}|${a.variacaoId}`) ?? new Map<string, number>();
        const soma = (m: Map<string, number>, de: number, ate: number) => {
          let s = 0;
          for (let d = de; d < ate; d++) s += m.get(diaIso(new Date(agora.getTime() - d * 86400_000))) ?? 0;
          return s;
        };
        const visitas30 = Number(vis.total_visits ?? soma(visDia, 0, 30)), visitas7 = soma(visDia, 0, 7), visitasAnt7 = soma(visDia, 7, 14);
        const vendas30 = soma(venDia, 0, 30), vendas7 = soma(venDia, 0, 7), vendasAnt7 = soma(venDia, 7, 14);
        // catálogo: quem está ganhando e por quanto
        let cat: { status?: string; price_to_win?: number | null; winner?: { price?: number } | null } | null = null;
        if (a.catalogo) {
          if (!catalogoCache.has(a.anuncioId)) {
            const c = await ml.chamar(`/items/${a.anuncioId}/price_to_win?siteId=MLB&version=v2`);
            catalogoCache.set(a.anuncioId, c.status === 200 ? JSON.parse(c.corpo) : null);
          }
          cat = catalogoCache.get(a.anuncioId) ?? null;
        }
        // custos no preço atual
        const preco = Number(a.preco ?? item?.price ?? 0);
        let margemPct: number | null = null, tarifa: number | null = null, frete: number | null = null;
        // sugestão de preço: só quando ganha o catálogo sem passar do piso de margem (quem aplica é a pessoa, na tela)
        let precoSugerido: number | null = null, margemSugerida: number | null = null, sugestaoMotivo: string | null = null;
        const tipo = a.tipoAnuncio ?? r.tipoAnuncioPadrao;
        const ads = adsPorUnidade(Number(a.adsCusto30 ?? 0), vendas30);
        if (preco > 0) {
          const t = await tarifaML(ml, preco, tipo, a.categoriaId);
          frete = await freteML(ml, { preco, tipo, itemId: a.anuncioId, freteGratis: a.freteGratis });
          tarifa = t.total;
          if (a.produtoId) {
            const custo = await custoDoProduto(a.produtoId);
            const fixos = { custo, impostoPct: imp.pct, embalagem: Number(r.embalagemCusto), outrosPct: Number(r.outrosCustosPct), ads };
            margemPct = calcularCustos({ preco, tarifaPct: t.pct, tarifaFixa: t.fixa, frete: frete ?? 0, ...fixos }).margemPct;
            const alvo = Number(cat?.price_to_win ?? 0);
            if (a.status === "active" && cat && cat.status !== "winning" && alvo > 0 && alvo < preco) {
              const t2 = await tarifaML(ml, alvo, tipo, a.categoriaId);
              const f2 = await freteML(ml, { preco: alvo, tipo, itemId: a.anuncioId, freteGratis: a.freteGratis });
              const m2 = calcularCustos({ preco: alvo, tarifaPct: t2.pct, tarifaFixa: t2.fixa, frete: f2 ?? 0, ...fixos }).margemPct;
              if (m2 >= Number(r.margemMinimaPct)) {
                precoSugerido = alvo; margemSugerida = m2;
                sugestaoMotivo = `Baixar de ${brl(preco)} para ${brl(alvo)} ganha o catálogo e a margem fica em ${m2.toFixed(1)}% (piso ${Number(r.margemMinimaPct)}%).`;
              } else {
                sugestaoMotivo = `Para ganhar o catálogo o preço teria que ser ${brl(alvo)}, com margem de ${m2.toFixed(1)}%: abaixo do piso de ${Number(r.margemMinimaPct)}%. Sem sugestão.`;
              }
            }
          }
        }
        const cl = classificarAnuncio({
          status: a.status ?? "active", catalogoStatus: cat?.status ?? null, precoVencedor: cat?.winner?.price ?? null, precoParaGanhar: cat?.price_to_win ?? null,
          visitas30, visitas7, visitasAnt7, vendas30, vendas7, vendasAnt7, margemPct, margemMinima: Number(r.margemMinimaPct),
        });
        if (cl.desempenho === "GANHANDO") res.ganhando++;
        if (cl.desempenho === "PERDENDO" || cl.desempenho === "PREJUIZO") res.perdendo++;
        await prisma.anuncioMarketplace.update({
          where: { id: a.id },
          data: {
            visitas30, visitas7, visitasAnt7, vendas30, vendas7, vendasAnt7, catalogoStatus: cat?.status ?? null,
            precoParaGanhar: cat?.price_to_win != null ? D(Number(cat.price_to_win)) : null, precoVencedor: cat?.winner?.price != null ? D(Number(cat.winner.price)) : null,
            tarifaVenda: tarifa != null ? D(tarifa) : null, freteVendedor: frete != null ? D(frete) : null,
            desempenho: cl.desempenho, motivo: cl.motivo, analisadoEm: agora, erro: null,
            precoSugerido: precoSugerido != null ? D(precoSugerido) : null, margemSugerida: margemSugerida != null ? D(margemSugerida) : null, sugestaoMotivo,
          },
        });
        if (precoSugerido != null) res.sugestoes++;
        // o que mudou para pior desde a análise anterior (vai no alerta diário do WhatsApp)
        if (a.analisadoEm) {
          const base = { anuncioId: a.anuncioId, titulo: a.titulo };
          if (cl.desempenho === "PREJUIZO" && a.desempenho !== "PREJUIZO") res.mudancas.push({ ...base, tipo: "PREJUIZO", detalhe: `margem ${margemPct?.toFixed(1)}% a ${brl(preco)}` });
          if (cat?.status === "competing" && a.catalogoStatus && a.catalogoStatus !== "competing") res.mudancas.push({ ...base, tipo: "CATALOGO", detalhe: `vencedor a ${cat.winner?.price != null ? brl(Number(cat.winner.price)) : "?"}${precoSugerido != null ? `, sugestão ${brl(precoSugerido)}` : ""}` });
        }
        if (a.status === "active" || a.status === "paused") {
          const antes = a0.estoqueCanal, agoraQtd = a.estoqueCanal;
          if (agoraQtd === 0 && antes != null && antes > 0) res.mudancas.push({ anuncioId: a.anuncioId, titulo: a.titulo, tipo: "ESTOQUE", detalhe: "zerou no Mercado Livre" });
        }
        // foto do dia (30 dias de visitas e vendas: a tendência e o gráfico saem daqui)
        for (let d = 0; d < 30; d++) {
          const dia = diaIso(new Date(agora.getTime() - d * 86400_000));
          const v = visDia.get(dia) ?? 0, s = venDia.get(dia) ?? 0;
          if (!v && !s && d > 0) continue;
          const data = { visitas: v, vendas: s, ...(d === 0 ? { preco: preco ? D(preco) : null, catalogoStatus: cat?.status ?? null } : {}) };
          await prisma.anuncioMetrica.upsert({ where: { anuncioRefId_dia: { anuncioRefId: a.id, dia: new Date(`${dia}T00:00:00Z`) } }, create: { anuncioRefId: a.id, dia: new Date(`${dia}T00:00:00Z`), ...data }, update: data });
        }
        res.anuncios++;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        res.erros.push(`${a0.anuncioId}: ${msg}`);
        await prisma.anuncioMarketplace.update({ where: { id: a0.id }, data: { erro: msg } });
      }
    }
    if (!deps.ids) {
      await prisma.integracaoMarketplace.update({
        where: { id: CANAL_ML },
        data: { ultimaAnaliseEm: agora, ultimaAnaliseMsg: `${res.anuncios} anúncio(s) analisado(s): ${res.ganhando} ganhando, ${res.perdendo} perdendo${res.erros.length ? `, ${res.erros.length} erro(s): ${res.erros[0]}` : ""}` },
      });
    }
    return res;
  });
}

// ---------- estoque

export type ResumoEstoqueML = { conferidos: number; enviados: number; erros: string[] };

/** Disponível do produto na empresa do Mercado Livre (físico − reservado, sem os carros), inteiro e sem negativo. */
export async function disponivelParaML(produtoId: string) {
  const r = await prisma.$transaction((tx) => resumoProduto(tx, produtoId));
  return Math.max(0, Math.floor(r.disponivel));
}

/** Manda o estoque do MXERP para os anúncios ligados a produtos que controlam estoque, só quando mudou. */
export async function sincronizarEstoqueML(deps: DepsML & { forcar?: boolean } = {}): Promise<ResumoEstoqueML | { ignorado: string }> {
  const r = await integracaoML();
  if (!r?.refreshTokenCifrado || !r.ativo) return { ignorado: "Mercado Livre não conectado" };
  if (!r.sincronizarEstoque && !deps.forcar) return { ignorado: "envio de estoque desligado" };
  return naLoja(r.empresaId, async () => {
    const ml = await ClienteML.criar(deps);
    const anuncios = await prisma.anuncioMarketplace.findMany({
      where: { canal: CANAL_ML, produtoId: { not: null }, status: { in: ["active", "paused"] }, produto: { controlaEstoque: true }, OR: [{ logistica: null }, { logistica: { not: "fulfillment" } }] },
    });
    const res: ResumoEstoqueML = { conferidos: 0, enviados: 0, erros: [] };
    for (const a of anuncios) {
      res.conferidos++;
      try {
        const qtd = await disponivelParaML(a.produtoId!);
        if (qtd === a.estoqueCanal && qtd === a.estoqueEnviado && !deps.forcar) continue;
        const corpo = a.variacaoId ? { variations: [{ id: Number(a.variacaoId), available_quantity: qtd }] } : { available_quantity: qtd };
        await ml.enviarOk("PUT", `/items/${a.anuncioId}`, corpo);
        await prisma.anuncioMarketplace.update({ where: { id: a.id }, data: { estoqueCanal: qtd, estoqueEnviado: qtd, erro: null } });
        res.enviados++;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        res.erros.push(`${a.anuncioId}: ${msg}`);
        await prisma.anuncioMarketplace.update({ where: { id: a.id }, data: { erro: `Estoque não enviado: ${msg}` } });
      }
    }
    return res;
  });
}

// ---------- alterar pela tela

/** Troca o preço ou pausa/reativa um anúncio no Mercado Livre e guarda o novo estado. */
export async function alterarAnuncioML(id: string, mudar: { preco?: number; status?: "active" | "paused" }, deps: DepsML = {}) {
  try {
    await alterar(id, mudar, deps);
  } catch (e) {
    // o menu da linha fecha ao enviar: o motivo fica na própria linha da lista
    await prisma.anuncioMarketplace.update({ where: { id }, data: { erro: `${mudar.preco != null ? "Preço não alterado" : "Situação não alterada"}: ${e instanceof Error ? e.message : String(e)}` } });
    throw e;
  }
}

async function alterar(id: string, mudar: { preco?: number; status?: "active" | "paused" }, deps: DepsML) {
  const a = await prisma.anuncioMarketplace.findUniqueOrThrow({ where: { id } });
  const ml = await ClienteML.criar(deps);
  if (mudar.preco != null) {
    if (!(mudar.preco > 0)) throw new MercadoLivreError("Informe um preço maior que zero");
    const corpo = a.variacaoId ? { variations: [{ id: Number(a.variacaoId), price: arred(mudar.preco) }] } : { price: arred(mudar.preco) };
    await ml.enviarOk("PUT", `/items/${a.anuncioId}`, corpo);
    await prisma.anuncioMarketplace.update({ where: { id }, data: { preco: D(mudar.preco), erro: null } });
  }
  if (mudar.status) {
    await ml.enviarOk("PUT", `/items/${a.anuncioId}`, { status: mudar.status });
    await prisma.anuncioMarketplace.updateMany({ where: { canal: CANAL_ML, anuncioId: a.anuncioId }, data: { status: mudar.status } });
  }
}

/** Aplica a sugestão de preço da análise (ganhar o catálogo sem passar do piso). Só é chamada depois da confirmação na tela. */
export async function aplicarSugestaoPreco(id: string, deps: DepsML = {}) {
  const a = await prisma.anuncioMarketplace.findUniqueOrThrow({ where: { id } });
  if (a.precoSugerido == null) throw new MercadoLivreError("Este anúncio não tem sugestão de preço: analise de novo");
  const preco = Number(a.precoSugerido);
  await alterarAnuncioML(id, { preco }, deps);
  await prisma.anuncioMarketplace.update({ where: { id }, data: { precoSugerido: null, margemSugerida: null, sugestaoMotivo: `Preço alterado para ${preco.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} pela sugestão. A próxima análise confere o catálogo.` } });
  return preco;
}
