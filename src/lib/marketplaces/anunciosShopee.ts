import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { naLoja } from "@/lib/empresa/loja";
import { resumoProduto } from "@/lib/estoque/estoque";
import { cm } from "@/lib/frete/melhorEnvio";
import { produtoPorSku } from "./mercadolivre";
import { custoDoProduto, impostoPct } from "./custosML";
import type { Mudanca } from "./extrasML";
import { ClienteShopee, ShopeeError, faixasDaIntegracao, integracaoShopee, variacaoShopee, type DepsShopee, type PedidoShopee } from "./shopee";
import { NAO_ENCERRADO, classificarAnuncio } from "./tipos";
import { CANAL_SHOPEE, custosShopee, precoParaMargemShopee, statusAnuncioShopee } from "./tiposShopee";

/**
 * Anúncios da Shopee no MXERP (mesma tabela e mesmas telas do Mercado Livre, canal SHOPEE):
 *  - importarAnunciosShopee: traz os anúncios (e as variações, "models") e liga ao produto pelo SKU;
 *  - analisarAnunciosShopee: visitas (a Shopee só dá o total acumulado: o do dia sai da diferença com a véspera),
 *    vendas dos pedidos, margem pela tabela de comissão e a classificação ganhando/perdendo. Com margem abaixo da
 *    mínima, sugere o preço que fecha a margem (aplicado só com confirmação na tela);
 *  - sincronizarEstoqueShopee: manda o disponível do MXERP para os anúncios ligados (só quando mudou);
 *  - alterarAnuncioShopee: preço e pausar (unlist)/reativar;
 *  - publicarProdutoShopee: cria o anúncio a partir do cadastro do produto (fotos, peso, medidas, NCM).
 * Tudo roda na empresa da integração.
 */

const D = (v: number) => new Prisma.Decimal(v.toFixed(2));
const arred = (v: number) => Math.round(v * 100) / 100;
const diaIso = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

type PrecoInfo = { current_price?: number; original_price?: number };
type EstoqueInfo = { summary_info?: { total_available_stock?: number } };
type ItemBase = {
  item_id: number; item_name: string; item_sku?: string; item_status: string; category_id?: number; has_model?: boolean;
  price_info?: PrecoInfo[]; stock_info_v2?: EstoqueInfo; image?: { image_url_list?: string[] };
};
type Modelo = { model_id: number; model_sku?: string; model_name?: string; price_info?: PrecoInfo[]; stock_info_v2?: EstoqueInfo; tier_index?: number[] };
type Extra = { item_id: number; sale?: number; views?: number; likes?: number; rating_star?: number; comment_count?: number };
export type ItemShopee = ItemBase & { modelos: Modelo[]; extra: Extra | null; nomesModelos: Map<number, string> };

const preco = (p?: PrecoInfo[]) => Number(p?.[0]?.current_price ?? p?.[0]?.original_price ?? 0);
const estoque = (s?: EstoqueInfo) => Number(s?.summary_info?.total_available_stock ?? 0);

/** Ids de todos os anúncios da loja (no ar e pausados). */
async function idsDaLoja(sh: ClienteShopee) {
  const ids: number[] = [];
  for (let offset = 0, volta = 0; volta < 200; volta++) {
    const r = await sh.get<{ item?: { item_id: number }[]; has_next_page?: boolean; next_offset?: number }>("/api/v2/product/get_item_list", { offset, page_size: 100, item_status: ["NORMAL", "UNLIST"] });
    ids.push(...(r.item ?? []).map((i) => i.item_id));
    if (!r.has_next_page) break;
    offset = r.next_offset ?? offset + 100;
  }
  return ids;
}

/** Detalhe, variações e números (vendas e visitas acumuladas) de vários anúncios. */
export async function itensShopee(sh: ClienteShopee, ids: (number | string)[]): Promise<ItemShopee[]> {
  const out: ItemShopee[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const lote = ids.slice(i, i + 50).join(",");
    const base = await sh.get<{ item_list?: ItemBase[] }>("/api/v2/product/get_item_base_info", { item_id_list: lote });
    const extra = await sh.get<{ item_list?: Extra[] }>("/api/v2/product/get_item_extra_info", { item_id_list: lote }).catch(() => ({ item_list: [] as Extra[] }));
    const porId = new Map((extra.item_list ?? []).map((x) => [x.item_id, x]));
    for (const it of base.item_list ?? []) {
      let modelos: Modelo[] = [];
      const nomes = new Map<number, string>();
      if (it.has_model) {
        const m = await sh.get<{ model?: Modelo[]; tier_variation?: { option_list?: { option: string }[] }[] }>("/api/v2/product/get_model_list", { item_id: it.item_id });
        modelos = m.model ?? [];
        for (const x of modelos) {
          const nome = x.model_name || (x.tier_index ?? []).map((t, k) => m.tier_variation?.[k]?.option_list?.[t]?.option).filter(Boolean).join(" / ");
          if (nome) nomes.set(x.model_id, nome);
        }
      }
      out.push({ ...it, modelos, extra: porId.get(it.item_id) ?? null, nomesModelos: nomes });
    }
  }
  return out;
}

const link = (shopId: string, itemId: number | string) => `https://shopee.com.br/product/${shopId}/${itemId}`;

/** Grava (ou atualiza) o anúncio e as variações; liga ao produto pelo SKU quando ainda não tem vínculo. */
export async function gravarItemShopee(shopId: string, item: ItemShopee, extra: Partial<Prisma.AnuncioMarketplaceUncheckedCreateInput> = {}) {
  const comum = {
    status: statusAnuncioShopee(item.item_status), categoriaId: item.category_id != null ? String(item.category_id) : null, permalink: link(shopId, item.item_id),
    imagem: item.image?.image_url_list?.[0] ?? null, freteGratis: true, logistica: null as string | null, catalogo: false,
    vendidosTotal: item.extra?.sale ?? null,
  };
  const linhas = item.modelos.length
    ? item.modelos.map((m) => ({ variacaoId: variacaoShopee(m.model_id), sku: m.model_sku?.trim() || null, preco: preco(m.price_info), estoque: estoque(m.stock_info_v2), titulo: `${item.item_name}${item.nomesModelos.get(m.model_id) ? ` · ${item.nomesModelos.get(m.model_id)}` : ""}` }))
    : [{ variacaoId: "", sku: item.item_sku?.trim() || null, preco: preco(item.price_info), estoque: estoque(item.stock_info_v2), titulo: item.item_name }];
  const gravados = [];
  for (const l of linhas) {
    const chave = { canal_anuncioId_variacaoId: { canal: CANAL_SHOPEE, anuncioId: String(item.item_id), variacaoId: l.variacaoId } };
    const atual = await prisma.anuncioMarketplace.findUnique({ where: chave, select: { produtoId: true } });
    const produtoId = atual?.produtoId ?? (l.sku ? await produtoPorSku(l.sku) : null);
    const dados = { ...comum, titulo: l.titulo, sku: l.sku, preco: D(l.preco), estoqueCanal: l.estoque, produtoId, ...extra };
    gravados.push(await prisma.anuncioMarketplace.upsert({ where: chave, create: { canal: CANAL_SHOPEE, anuncioId: String(item.item_id), variacaoId: l.variacaoId, ...dados }, update: dados }));
  }
  return gravados;
}

export async function importarAnunciosShopee(deps: DepsShopee = {}) {
  const sh = await ClienteShopee.criar(deps);
  const ids = await idsDaLoja(sh);
  const itens = await itensShopee(sh, ids);
  let n = 0, ligados = 0;
  for (const it of itens) for (const a of await gravarItemShopee(sh.shopId, it)) { n++; if (a.produtoId) ligados++; }
  // anúncio que não veio mais foi excluído na Shopee
  const vistos = new Set(itens.map((i) => String(i.item_id)));
  const sumiram = (await prisma.anuncioMarketplace.findMany({ where: { canal: CANAL_SHOPEE, ...NAO_ENCERRADO }, select: { id: true, anuncioId: true } })).filter((a) => !vistos.has(a.anuncioId));
  if (itens.length && sumiram.length) await prisma.anuncioMarketplace.updateMany({ where: { id: { in: sumiram.map((a) => a.id) } }, data: { status: "closed" } });
  return { anuncios: n, ligados };
}

// ---------- análise

/** Unidades vendidas por anúncio (e variação) por dia, dos pedidos pagos dos últimos 30 dias. */
async function vendasPorDia(desde: Date) {
  const pedidos = await prisma.pedidoMarketplace.findMany({
    where: { canal: CANAL_SHOPEE, dataPedido: { gte: desde }, etapa: { notIn: ["CANCELADO", "AGUARDANDO_PAGAMENTO"] } },
    select: { dataPedido: true, dados: true },
  });
  const m = new Map<string, Map<string, number>>();
  for (const p of pedidos) {
    const dia = diaIso(p.dataPedido);
    for (const i of (p.dados as unknown as PedidoShopee).item_list ?? []) {
      const chave = `${i.item_id}|${variacaoShopee(i.model_id)}`;
      const porDia = m.get(chave) ?? new Map<string, number>();
      porDia.set(dia, (porDia.get(dia) ?? 0) + Number(i.model_quantity_purchased));
      m.set(chave, porDia);
    }
  }
  return m;
}

export type ResumoAnaliseShopee = { anuncios: number; ganhando: number; perdendo: number; sugestoes: number; erros: string[]; mudancas: Mudanca[] };

/** Analisa os anúncios (todos os no ar e pausados, ou só `ids`). */
export async function analisarAnunciosShopee(deps: DepsShopee & { ids?: string[] } = {}): Promise<ResumoAnaliseShopee> {
  const r = await integracaoShopee();
  if (!r?.refreshTokenCifrado) throw new ShopeeError("A Shopee não está conectada");
  return naLoja(r.empresaId, async () => {
    const sh = await ClienteShopee.criar(deps);
    const agora = deps.agora ?? new Date();
    const hoje = diaIso(agora);
    const desde = new Date(agora.getTime() - 30 * 86400_000);
    if (!deps.ids) await prisma.integracaoMarketplace.update({ where: { id: CANAL_SHOPEE }, data: { ultimaAnaliseEm: agora, ultimaAnaliseMsg: "Analisando os anúncios…" } });
    const vendas = await vendasPorDia(desde);
    const imp = await impostoPct(r);
    const fixos = { impostoPct: imp.pct, embalagem: Number(r.embalagemCusto), outrosPct: Number(r.outrosCustosPct), faixas: faixasDaIntegracao(r), extra: Number(r.tarifaExtraItem) };
    const minima = Number(r.margemMinimaPct);
    const anuncios = await prisma.anuncioMarketplace.findMany({ where: { canal: CANAL_SHOPEE, ...(deps.ids ? { id: { in: deps.ids } } : { status: { in: ["active", "paused"] } }) }, orderBy: { anuncioId: "asc" } });
    const itens = new Map((await itensShopee(sh, [...new Set(anuncios.map((a) => a.anuncioId))])).map((i) => [String(i.item_id), i]));
    for (const it of itens.values()) await gravarItemShopee(sh.shopId, it);
    const res: ResumoAnaliseShopee = { anuncios: 0, ganhando: 0, perdendo: 0, sugestoes: 0, erros: [], mudancas: [] };
    for (const a0 of anuncios) {
      try {
        const a = await prisma.anuncioMarketplace.findUniqueOrThrow({ where: { id: a0.id } });
        const item = itens.get(a.anuncioId);
        // visitas do dia = total acumulado agora − total da última análise (a Shopee não dá visitas por dia)
        const total = item?.extra?.views;
        const delta = total != null && a.visitasTotal != null && a.analisadoEm && diaIso(a.analisadoEm) !== hoje ? Math.max(0, total - a.visitasTotal) : null;
        const diaHoje = new Date(`${hoje}T00:00:00Z`);
        if (delta != null) {
          await prisma.anuncioMetrica.upsert({ where: { anuncioRefId_dia: { anuncioRefId: a.id, dia: diaHoje } }, create: { anuncioRefId: a.id, dia: diaHoje, visitas: delta }, update: { visitas: delta } });
        }
        const venDia = vendas.get(`${a.anuncioId}|${a.variacaoId}`) ?? new Map<string, number>();
        const metricas = await prisma.anuncioMetrica.findMany({ where: { anuncioRefId: a.id, dia: { gte: new Date(`${diaIso(desde)}T00:00:00Z`) } } });
        const visDia = new Map(metricas.map((m) => [m.dia.toISOString().slice(0, 10), m.visitas]));
        const soma = (m: Map<string, number>, de: number, ate: number) => {
          let s = 0;
          for (let d = de; d < ate; d++) s += m.get(diaIso(new Date(agora.getTime() - d * 86400_000))) ?? 0;
          return s;
        };
        const temVisitas = metricas.length > 0;
        const visitas30 = temVisitas ? soma(visDia, 0, 30) : 0, visitas7 = soma(visDia, 0, 7), visitasAnt7 = soma(visDia, 7, 14);
        const vendas30 = soma(venDia, 0, 30), vendas7 = soma(venDia, 0, 7), vendasAnt7 = soma(venDia, 7, 14);
        const precoAtual = Number(a.preco ?? 0);
        let margemPct: number | null = null, tarifa: number | null = null;
        let precoSugerido: number | null = null, margemSugerida: number | null = null, sugestaoMotivo: string | null = null;
        if (precoAtual > 0) {
          const ads = 0;
          const c = custosShopee(precoAtual, { ...fixos, custo: a.produtoId ? await custoDoProduto(a.produtoId) : 0, ads });
          tarifa = c.tarifa;
          if (a.produtoId) {
            margemPct = c.margemPct;
            // margem abaixo do piso: o preço que fecha a margem mínima (quem aplica é a pessoa, na tela)
            if (a.status === "active" && c.margemPct < minima && c.custo > 0) {
              const alvo = precoParaMargemShopee(minima, { ...fixos, custo: c.custo });
              if (alvo && alvo.preco > precoAtual) {
                precoSugerido = alvo.preco; margemSugerida = alvo.custos.margemPct;
                sugestaoMotivo = `Margem de ${c.margemPct.toFixed(1)}% a ${brl(precoAtual)}, abaixo da mínima de ${minima}%. A ${brl(alvo.preco)} a margem fica em ${alvo.custos.margemPct.toFixed(1)}%.`;
              }
            }
          }
        }
        const cl = classificarAnuncio({
          status: a.status ?? "active", catalogoStatus: null, precoVencedor: null, precoParaGanhar: null, marketplace: "Shopee",
          visitas30, visitas7, visitasAnt7, vendas30, vendas7, vendasAnt7, margemPct, margemMinima: minima,
        });
        const motivo = temVisitas ? cl.motivo : `${cl.motivo} (visitas por dia aparecem a partir da 2ª análise)`;
        if (cl.desempenho === "GANHANDO") res.ganhando++;
        if (cl.desempenho === "PERDENDO" || cl.desempenho === "PREJUIZO") res.perdendo++;
        await prisma.anuncioMarketplace.update({
          where: { id: a.id },
          data: {
            visitas30: temVisitas ? visitas30 : null, visitas7, visitasAnt7, vendas30, vendas7, vendasAnt7, visitasTotal: total ?? a.visitasTotal,
            tarifaVenda: tarifa != null ? D(tarifa) : null, freteVendedor: D(0), desempenho: cl.desempenho, motivo, analisadoEm: agora, erro: null,
            precoSugerido: precoSugerido != null ? D(precoSugerido) : null, margemSugerida: margemSugerida != null ? D(margemSugerida) : null, sugestaoMotivo,
          },
        });
        if (precoSugerido != null) res.sugestoes++;
        if (a.analisadoEm && cl.desempenho === "PREJUIZO" && a.desempenho !== "PREJUIZO") res.mudancas.push({ anuncioId: a.anuncioId, titulo: a.titulo, tipo: "PREJUIZO", detalhe: `margem ${margemPct?.toFixed(1)}% a ${brl(precoAtual)}` });
        if ((a.status === "active" || a.status === "paused") && a.estoqueCanal === 0 && a0.estoqueCanal != null && a0.estoqueCanal > 0) res.mudancas.push({ anuncioId: a.anuncioId, titulo: a.titulo, tipo: "ESTOQUE", detalhe: "zerou na Shopee" });
        // vendas do dia na foto diária (o gráfico de visitas usa as fotos)
        for (let d = 0; d < 30; d++) {
          const dia = diaIso(new Date(agora.getTime() - d * 86400_000));
          const s = venDia.get(dia) ?? 0;
          if (!s && d > 0) continue;
          const chave = new Date(`${dia}T00:00:00Z`);
          const data = { vendas: s, ...(d === 0 ? { preco: precoAtual ? D(precoAtual) : null } : {}) };
          await prisma.anuncioMetrica.upsert({ where: { anuncioRefId_dia: { anuncioRefId: a.id, dia: chave } }, create: { anuncioRefId: a.id, dia: chave, ...data }, update: data });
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
        where: { id: CANAL_SHOPEE },
        data: { ultimaAnaliseEm: agora, ultimaAnaliseMsg: `${res.anuncios} anúncio(s) analisado(s): ${res.ganhando} ganhando, ${res.perdendo} perdendo${res.erros.length ? `, ${res.erros.length} erro(s): ${res.erros[0]}` : ""}` },
      });
    }
    return res;
  });
}

// ---------- estoque

/** Disponível do produto na empresa da Shopee (físico − reservado, sem os carros), inteiro e sem negativo. */
export async function disponivelParaShopee(produtoId: string) {
  const r = await prisma.$transaction((tx) => resumoProduto(tx, produtoId));
  return Math.max(0, Math.floor(r.disponivel));
}

export type ResumoEstoqueShopee = { conferidos: number; enviados: number; erros: string[] };

/** Manda o estoque do MXERP para os anúncios ligados a produtos que controlam estoque, só quando mudou. */
export async function sincronizarEstoqueShopee(deps: DepsShopee & { forcar?: boolean } = {}): Promise<ResumoEstoqueShopee | { ignorado: string }> {
  const r = await integracaoShopee();
  if (!r?.refreshTokenCifrado || !r.ativo) return { ignorado: "Shopee não conectada" };
  if (!r.sincronizarEstoque && !deps.forcar) return { ignorado: "envio de estoque desligado" };
  return naLoja(r.empresaId, async () => {
    const sh = await ClienteShopee.criar(deps);
    const anuncios = await prisma.anuncioMarketplace.findMany({ where: { canal: CANAL_SHOPEE, produtoId: { not: null }, status: { in: ["active", "paused"] }, produto: { controlaEstoque: true } } });
    const res: ResumoEstoqueShopee = { conferidos: 0, enviados: 0, erros: [] };
    for (const a of anuncios) {
      res.conferidos++;
      try {
        const qtd = await disponivelParaShopee(a.produtoId!);
        if (qtd === a.estoqueCanal && qtd === a.estoqueEnviado && !deps.forcar) continue;
        await sh.post("/api/v2/product/update_stock", { item_id: Number(a.anuncioId), stock_list: [{ model_id: Number(a.variacaoId || 0), seller_stock: [{ stock: qtd }] }] });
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

// ---------- alterar pela tela (sempre depois de confirmar)

/** Troca o preço ou pausa/reativa um anúncio na Shopee. O motivo de uma falha fica na própria linha da lista. */
export async function alterarAnuncioShopee(id: string, mudar: { preco?: number; status?: "active" | "paused" }, deps: DepsShopee = {}) {
  const a = await prisma.anuncioMarketplace.findUniqueOrThrow({ where: { id } });
  try {
    if (a.canal !== CANAL_SHOPEE) throw new ShopeeError("Este anúncio não é da Shopee");
    const sh = await ClienteShopee.criar(deps);
    if (mudar.preco != null) {
      if (!(mudar.preco > 0)) throw new ShopeeError("Informe um preço maior que zero");
      await sh.post("/api/v2/product/update_price", { item_id: Number(a.anuncioId), price_list: [{ model_id: Number(a.variacaoId || 0), original_price: arred(mudar.preco) }] });
      await prisma.anuncioMarketplace.update({ where: { id }, data: { preco: D(mudar.preco), erro: null } });
    }
    if (mudar.status) {
      await sh.post("/api/v2/product/unlist_item", { item_list: [{ item_id: Number(a.anuncioId), unlist: mudar.status === "paused" }] });
      await prisma.anuncioMarketplace.updateMany({ where: { canal: CANAL_SHOPEE, anuncioId: a.anuncioId }, data: { status: mudar.status } });
    }
  } catch (e) {
    await prisma.anuncioMarketplace.update({ where: { id }, data: { erro: `${mudar.preco != null ? "Preço não alterado" : "Situação não alterada"}: ${e instanceof Error ? e.message : String(e)}` } });
    throw e;
  }
}

/** Aplica a sugestão de preço da análise. Só é chamada depois da confirmação na tela. */
export async function aplicarSugestaoShopee(id: string, deps: DepsShopee = {}) {
  const a = await prisma.anuncioMarketplace.findUniqueOrThrow({ where: { id } });
  if (a.precoSugerido == null) throw new ShopeeError("Este anúncio não tem sugestão de preço: analise de novo");
  const p = Number(a.precoSugerido);
  await alterarAnuncioShopee(id, { preco: p }, deps);
  await prisma.anuncioMarketplace.update({ where: { id }, data: { precoSugerido: null, margemSugerida: null, sugestaoMotivo: `Preço alterado para ${brl(p)} pela sugestão.` } });
  return p;
}

// ---------- publicação

export type CategoriaShopee = { id: number; nome: string };
export type AtributoShopee = { id: number; nome: string; obrigatorio: boolean; tipo: string; valores: { id: number; nome: string }[] };

let cacheCategorias: { ate: number; mapa: Map<number, { nome: string; pai: number }> } | null = null;

/** Árvore de categorias (em português), guardada por 6 horas: dá o caminho "Casa › Decoração › Vasos". */
async function categorias(sh: ClienteShopee) {
  if (cacheCategorias && cacheCategorias.ate > Date.now()) return cacheCategorias.mapa;
  const r = await sh.get<{ category_list?: { category_id: number; parent_category_id: number; original_category_name: string; display_category_name?: string }[] }>("/api/v2/product/get_category", { language: "pt-br" });
  const mapa = new Map((r.category_list ?? []).map((c) => [c.category_id, { nome: c.display_category_name || c.original_category_name, pai: c.parent_category_id }]));
  cacheCategorias = { ate: Date.now() + 6 * 3600_000, mapa };
  return mapa;
}

const caminho = (mapa: Map<number, { nome: string; pai: number }>, id: number) => {
  const partes: string[] = [];
  for (let c = mapa.get(id), k = 0; c && k < 8; c = mapa.get(c.pai), k++) partes.unshift(c.nome);
  return partes.join(" › ") || String(id);
};

/** Categorias sugeridas pela Shopee para o título. */
export async function sugerirCategoriasShopee(sh: ClienteShopee, titulo: string): Promise<CategoriaShopee[]> {
  const r = await sh.get<{ category_id?: number[] }>("/api/v2/product/category_recommend", { item_name: titulo.slice(0, 120) });
  const ids = (r.category_id ?? []).slice(0, 5);
  const mapa = ids.length ? await categorias(sh).catch(() => new Map()) : new Map();
  return ids.map((id) => ({ id, nome: caminho(mapa, id) }));
}

type AtributoApi = {
  attribute_id: number; original_attribute_name: string; display_attribute_name?: string; is_mandatory?: boolean; input_type?: string;
  attribute_value_list?: { value_id: number; original_value_name: string; display_value_name?: string }[];
};

/** Atributos da categoria (os obrigatórios primeiro). */
export async function atributosShopee(sh: ClienteShopee, categoriaId: number): Promise<AtributoShopee[]> {
  const r = await sh.get<{ attribute_list?: AtributoApi[] }>("/api/v2/product/get_attributes", { category_id: categoriaId, language: "pt-br" });
  return (r.attribute_list ?? [])
    .map((a) => ({
      id: a.attribute_id, nome: a.display_attribute_name || a.original_attribute_name, obrigatorio: !!a.is_mandatory, tipo: a.input_type ?? "TEXT_FILED",
      valores: (a.attribute_value_list ?? []).slice(0, 300).map((v) => ({ id: v.value_id, nome: v.display_value_name || v.original_value_name })),
    }))
    .sort((a, b) => Number(b.obrigatorio) - Number(a.obrigatorio));
}

export type ProdutoParaShopee = {
  id: string; codigo: string; nome: string; descricao: string; gtin: string | null; ncm: string | null; cest: string | null; origem: number;
  precoVenda: number; custo: number; disponivel: number; fotos: number; marca: string;
  pesoKg: number; medidas: { altura: number; largura: number; comprimento: number } | null; publicado: { anuncioId: string; permalink: string | null }[];
};

/** Lê o produto com o que a publicação precisa. */
export async function produtoParaShopee(produtoId: string): Promise<ProdutoParaShopee> {
  const r = await integracaoShopee();
  return naLoja(r?.empresaId ?? null, async () => {
    const p = await prisma.produto.findUniqueOrThrow({
      where: { id: produtoId },
      select: {
        id: true, codigo: true, nome: true, descricao: true, gtin: true, ncm: true, cest: true, origem: true, precoVenda: true, camposExtras: true, peso: true, pesoBruto: true, altura: true, largura: true, comprimento: true,
        anunciosMarketplace: { where: { canal: CANAL_SHOPEE, ...NAO_ENCERRADO }, select: { anuncioId: true, permalink: true } },
      },
    });
    const campos = await prisma.campoExtra.findMany({ where: { entidade: "PRODUTO" }, select: { id: true, nome: true } });
    const ce = (p.camposExtras ?? {}) as Record<string, string>;
    const marca = campos.find((x) => /^marca$/i.test(x.nome));
    const m = { altura: cm(Number(p.altura ?? 0)), largura: cm(Number(p.largura ?? 0)), comprimento: cm(Number(p.comprimento ?? 0)) };
    return {
      id: p.id, codigo: p.codigo, nome: p.nome, descricao: p.descricao ?? "", gtin: p.gtin?.trim() || null, ncm: p.ncm?.replace(/\D/g, "") || null, cest: p.cest?.replace(/\D/g, "") || null,
      origem: p.origem, precoVenda: Number(p.precoVenda), custo: await custoDoProduto(p.id), disponivel: await disponivelParaShopee(p.id),
      fotos: await prisma.anexo.count({ where: { entidade: "FOTO_PRODUTO", entidadeId: p.id } }), marca: marca ? String(ce[marca.id] ?? "").trim() : "",
      pesoKg: Number(p.pesoBruto ?? 0) || Number(p.peso ?? 0), medidas: m.altura && m.largura && m.comprimento ? m : null,
      publicado: p.anunciosMarketplace.map((a) => ({ anuncioId: a.anuncioId, permalink: a.permalink })),
    };
  });
}

export type DadosPublicacaoShopee = {
  produtoId: string; titulo: string; categoriaId: number; preco: number; quantidade: number; descricao: string; atributos: Record<string, string>;
};

/** Corpo do add_item (separado para os testes conferirem). */
export function corpoItemShopee(d: DadosPublicacaoShopee, p: ProdutoParaShopee, fotos: string[], logisticas: number[], attrs: AtributoShopee[], marca: { id: number; nome: string }) {
  const attribute_list = Object.entries(d.atributos).filter(([, v]) => v?.trim()).map(([id, v]) => {
    const a = attrs.find((x) => String(x.id) === id);
    const val = a?.valores.find((x) => String(x.id) === v || x.nome.toLowerCase() === v.trim().toLowerCase());
    return { attribute_id: Number(id), attribute_value_list: [val ? { value_id: val.id } : { value_id: 0, original_value_name: v.trim() }] };
  });
  let descricao = d.descricao.trim() || p.nome;
  if (descricao.length < 25) descricao = `${descricao}\n\nCódigo: ${p.codigo}`.padEnd(25, " ");
  return {
    item_name: d.titulo.trim().slice(0, 120), description: descricao.slice(0, 5000), original_price: arred(d.preco), item_sku: p.codigo,
    seller_stock: [{ stock: Math.max(0, Math.floor(d.quantidade)) }], weight: Math.max(0.01, Math.round(p.pesoKg * 1000) / 1000),
    ...(p.medidas ? { dimension: { package_height: Math.max(1, Math.ceil(p.medidas.altura)), package_length: Math.max(1, Math.ceil(p.medidas.comprimento)), package_width: Math.max(1, Math.ceil(p.medidas.largura)) } } : {}),
    category_id: d.categoriaId, image: { image_id_list: fotos }, condition: "NEW", item_status: "NORMAL",
    logistic_info: logisticas.map((id) => ({ logistic_id: id, enabled: true })),
    brand: { brand_id: marca.id, original_brand_name: marca.nome },
    ...(attribute_list.length ? { attribute_list } : {}),
    ...(p.gtin ? { gtin_code: p.gtin } : {}),
    // Brasil: dados fiscais do cadastro (a NF-e continua manual; a Shopee só confere)
    ...(p.ncm ? { tax_info: { ncm: p.ncm, origin: String(p.origem ?? 0), ...(p.cest ? { cest: p.cest } : {}) } } : {}),
  };
}

/** Atributos obrigatórios sem valor (o que impede a publicação). */
export const faltandoShopee = (attrs: AtributoShopee[], d: Pick<DadosPublicacaoShopee, "atributos">) => attrs.filter((a) => a.obrigatorio && !d.atributos[String(a.id)]?.trim()).map((a) => a.nome);

async function enviarFotos(sh: ClienteShopee, produtoId: string) {
  const fotos = await prisma.anexo.findMany({ where: { entidade: "FOTO_PRODUTO", entidadeId: produtoId }, orderBy: { ordem: "asc" }, take: 9 });
  const ids: string[] = [];
  for (const f of fotos) {
    const form = new FormData();
    form.append("image", new Blob([new Uint8Array(f.dados)], { type: f.tipo || "image/jpeg" }), f.nome || "foto.jpg");
    try {
      const r = await sh.ok<{ image_info?: { image_id?: string } }>("POST", "/api/v2/media_space/upload_image", {}, form);
      if (r.image_info?.image_id) ids.push(r.image_info.image_id);
    } catch { /* foto recusada: segue com as outras */ }
  }
  return ids;
}

/** Marca da categoria: a do campo extra "Marca" se existir na lista da Shopee; senão "Sem marca" (id 0). */
async function marcaDaCategoria(sh: ClienteShopee, categoriaId: number, marca: string) {
  if (marca) {
    try {
      const r = await sh.get<{ brand_list?: { brand_id: number; original_brand_name: string; display_brand_name?: string }[] }>("/api/v2/product/get_brand_list", { category_id: categoriaId, status: 1, offset: 0, page_size: 100 });
      const b = (r.brand_list ?? []).find((x) => [x.original_brand_name, x.display_brand_name].some((n) => n?.toLowerCase() === marca.toLowerCase()));
      if (b) return { id: b.brand_id, nome: b.original_brand_name };
    } catch { /* sem marca */ }
  }
  return { id: 0, nome: "NoBrand" };
}

async function logisticasAtivas(sh: ClienteShopee) {
  const r = await sh.get<{ logistics_channel_list?: { logistics_channel_id: number; enabled?: boolean; mask_channel_id?: number }[] }>("/api/v2/logistics/get_channel_list");
  return (r.logistics_channel_list ?? []).filter((c) => c.enabled && !c.mask_channel_id).map((c) => c.logistics_channel_id);
}

/** Publica um produto na Shopee. Devolve o anúncio criado (já ligado ao produto). */
export async function publicarProdutoShopee(d: DadosPublicacaoShopee, deps: DepsShopee = {}) {
  const r = await integracaoShopee();
  if (!r?.refreshTokenCifrado) throw new ShopeeError("A Shopee não está conectada (Vendas › Marketplaces › Shopee)");
  if (!d.titulo.trim()) throw new ShopeeError("Informe o título do anúncio");
  if (!d.categoriaId) throw new ShopeeError("Escolha a categoria do anúncio");
  if (!(d.preco > 0)) throw new ShopeeError("Informe o preço");
  const p = await produtoParaShopee(d.produtoId);
  if (p.publicado.length) throw new ShopeeError(`O produto ${p.codigo} já tem anúncio na Shopee (${p.publicado.map((x) => x.anuncioId).join(", ")})`);
  if (!p.fotos) throw new ShopeeError(`O produto ${p.codigo} não tem foto: a Shopee exige ao menos uma. Cadastre em Produtos › editar › Fotos`);
  if (!(p.pesoKg > 0)) throw new ShopeeError(`O produto ${p.codigo} está sem peso: a Shopee precisa dele para o frete. Cadastre o peso (kg) no produto`);
  if (d.quantidade < 1) throw new ShopeeError(`O produto ${p.codigo} está sem estoque disponível`);
  const sh = await ClienteShopee.criar(deps);
  const attrs = await atributosShopee(sh, d.categoriaId).catch(() => [] as AtributoShopee[]);
  const falta = faltandoShopee(attrs, d);
  if (falta.length) throw new ShopeeError(`Falta preencher: ${falta.join(", ")}`);
  const logs = await logisticasAtivas(sh);
  if (!logs.length) throw new ShopeeError("Nenhuma forma de envio ligada na loja: ative uma em Central do Vendedor › Configurações de envio");
  const marca = await marcaDaCategoria(sh, d.categoriaId, p.marca);
  const fotos = await enviarFotos(sh, p.id);
  if (!fotos.length) throw new ShopeeError("A Shopee não aceitou as fotos do produto (use JPG ou PNG de até 2 MB)");
  const novo = await sh.post<{ item_id?: number }>("/api/v2/product/add_item", corpoItemShopee(d, p, fotos, logs, attrs, marca));
  if (!novo.item_id) throw new ShopeeError("A Shopee não devolveu o número do anúncio criado: confira na Central do Vendedor");
  const [it] = await itensShopee(sh, [novo.item_id]);
  const gravados = it
    ? await gravarItemShopee(sh.shopId, it, { produtoId: p.id, publicadoPeloErp: true, estoqueEnviado: Math.floor(d.quantidade) })
    : [await prisma.anuncioMarketplace.create({ data: { canal: CANAL_SHOPEE, anuncioId: String(novo.item_id), titulo: d.titulo, sku: p.codigo, produtoId: p.id, publicadoPeloErp: true, status: "active", preco: D(d.preco), estoqueCanal: Math.floor(d.quantidade), estoqueEnviado: Math.floor(d.quantidade), permalink: link(sh.shopId, novo.item_id) } })];
  return gravados[0];
}

/**
 * Publicação de um produto no lote, sem tela: categoria = a 1ª sugerida, preço = o maior entre o preço de venda e o
 * da margem mínima, quantidade = disponível, descrição do cadastro. Categoria com atributo obrigatório fica de fora.
 */
export async function publicarAutomaticoShopee(produtoId: string, deps: DepsShopee = {}): Promise<{ ok: boolean; mensagem: string }> {
  const r = await integracaoShopee();
  const p = await produtoParaShopee(produtoId);
  try {
    if (p.publicado.length) return { ok: false, mensagem: `${p.codigo}: já anunciado` };
    const sh = await ClienteShopee.criar(deps);
    const [cat] = await sugerirCategoriasShopee(sh, p.nome);
    if (!cat) return { ok: false, mensagem: `${p.codigo}: a Shopee não sugeriu categoria; publique pelo Revisar` };
    const imp = await impostoPct(r);
    const alvo = p.custo > 0 ? precoParaMargemShopee(Number(r?.margemMinimaPct ?? 10), { custo: p.custo, impostoPct: imp.pct, embalagem: Number(r?.embalagemCusto ?? 0), outrosPct: Number(r?.outrosCustosPct ?? 0), faixas: faixasDaIntegracao(r), extra: Number(r?.tarifaExtraItem ?? 0) }) : null;
    const precoFinal = Math.max(p.precoVenda, alvo?.preco ?? 0);
    const a = await publicarProdutoShopee({ produtoId, titulo: p.nome, categoriaId: cat.id, preco: precoFinal, quantidade: p.disponivel, descricao: p.descricao || p.nome, atributos: {} }, deps);
    return { ok: true, mensagem: `${p.codigo}: publicado (${a.anuncioId}) a ${brl(precoFinal)}` };
  } catch (e) {
    return { ok: false, mensagem: `${p.codigo}: ${e instanceof Error ? e.message : String(e)}` };
  }
}
