import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { naLoja } from "@/lib/empresa/loja";
import { resumoProduto } from "@/lib/estoque/estoque";
import { cm } from "@/lib/frete/melhorEnvio";
import { produtoPorSku } from "../mercadolivre";
import { custoDoProduto } from "../custosML";
import type { Mudanca } from "../extrasML";
import { NAO_ENCERRADO, classificarAnuncio } from "../tipos";
import { MarketplaceError, type AnuncioNorm, type AtributoNorm, type CategoriaNorm, type DadosPublicar, type DepsMotor } from "./adaptador";
import { custosCanal, noCanal, oCanal, precoParaMargemCanal, type CanalMotor } from "./canais";
import { conexao, dadosPedido, fixosDoCanal, info, integracao } from "./motor";
import { adaptador } from "./registro";

/**
 * Anúncios dos canais do motor (mesma tabela e mesmas regras do Mercado Livre e da Shopee):
 *  - importar: traz os anúncios (e variações) e liga ao produto pelo SKU;
 *  - analisar: vendas dos pedidos (e visitas, se a API der), margem pela tabela de tarifa e a classificação
 *    ganhando/perdendo; margem abaixo da mínima sugere o preço que fecha a margem (aplicado só com confirmação);
 *  - estoque: manda o disponível do MXERP para os anúncios ligados (só quando mudou);
 *  - preço e pausar/reativar (sempre depois de confirmar na tela);
 *  - publicar: cria o anúncio a partir do cadastro (fotos, peso, medidas, NCM).
 */

const D = (v: number) => new Prisma.Decimal(v.toFixed(2));
const diaIso = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Grava (ou atualiza) um anúncio; liga ao produto pelo SKU quando ainda não tem vínculo. */
export async function gravarAnuncio(canal: CanalMotor, a: AnuncioNorm, extra: Partial<Prisma.AnuncioMarketplaceUncheckedCreateInput> = {}) {
  const chave = { canal_anuncioId_variacaoId: { canal, anuncioId: a.anuncioId, variacaoId: a.variacaoId } };
  const atual = await prisma.anuncioMarketplace.findUnique({ where: chave, select: { produtoId: true } });
  const produtoId = atual?.produtoId ?? (a.sku ? await produtoPorSku(a.sku) : null);
  const dados = {
    titulo: a.titulo, sku: a.sku, status: a.status, preco: D(a.preco), estoqueCanal: a.estoque, categoriaId: a.categoriaId ?? null, imagem: a.imagem ?? null,
    permalink: a.permalink ?? null, catalogo: false, ...(a.vendidosTotal != null ? { vendidosTotal: a.vendidosTotal } : {}), produtoId, ...extra,
  };
  return prisma.anuncioMarketplace.upsert({ where: chave, create: { canal, anuncioId: a.anuncioId, variacaoId: a.variacaoId, ...dados }, update: dados });
}

export async function importarAnuncios(canal: CanalMotor, deps: DepsMotor = {}) {
  const cx = await conexao(canal, deps);
  const lista = await adaptador(canal).anuncios(cx);
  let n = 0, ligados = 0;
  for (const a of lista) { const g = await gravarAnuncio(canal, a); n++; if (g.produtoId) ligados++; }
  // anúncio que não veio mais foi excluído no marketplace
  const vistos = new Set(lista.map((a) => `${a.anuncioId}|${a.variacaoId}`));
  const sumiram = (await prisma.anuncioMarketplace.findMany({ where: { canal, ...NAO_ENCERRADO }, select: { id: true, anuncioId: true, variacaoId: true } })).filter((a) => !vistos.has(`${a.anuncioId}|${a.variacaoId}`));
  if (lista.length && sumiram.length) await prisma.anuncioMarketplace.updateMany({ where: { id: { in: sumiram.map((a) => a.id) } }, data: { status: "closed" } });
  return { anuncios: n, ligados, lista };
}

// ---------- análise

/** Unidades vendidas por anúncio (e variação) por dia, dos pedidos pagos dos últimos 30 dias. */
async function vendasPorDia(canal: CanalMotor, desde: Date) {
  const pedidos = await prisma.pedidoMarketplace.findMany({
    where: { canal, dataPedido: { gte: desde }, etapa: { notIn: ["CANCELADO", "AGUARDANDO_PAGAMENTO"] } },
    select: { dataPedido: true, dados: true },
  });
  const m = new Map<string, Map<string, number>>();
  for (const p of pedidos) {
    const dia = diaIso(p.dataPedido);
    for (const i of dadosPedido(p.dados).itens) {
      const chave = `${i.anuncioId}|${i.variacaoId}`;
      const porDia = m.get(chave) ?? new Map<string, number>();
      porDia.set(dia, (porDia.get(dia) ?? 0) + Number(i.quantidade));
      m.set(chave, porDia);
    }
  }
  return m;
}

/** Visitas por dia que a API dá (quando dá): grava em AnuncioMetrica para a análise. Falha aqui não para a análise. */
async function gravarVisitas(canal: CanalMotor, de: Date, ate: Date, deps: DepsMotor) {
  const ad = adaptador(canal);
  if (!ad.visitas || !info(canal).recursos.visitas) return;
  const lista = await ad.visitas(await conexao(canal, deps), de, ate).catch(() => []);
  const ids = new Map((await prisma.anuncioMarketplace.findMany({ where: { canal }, select: { id: true, anuncioId: true, variacaoId: true } })).map((a) => [`${a.anuncioId}|${a.variacaoId}`, a.id]));
  for (const v of lista) {
    const id = ids.get(`${v.anuncioId}|${v.variacaoId}`) ?? ids.get(`${v.anuncioId}|`);
    if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(v.dia)) continue;
    const dia = new Date(`${v.dia}T00:00:00Z`);
    await prisma.anuncioMetrica.upsert({ where: { anuncioRefId_dia: { anuncioRefId: id, dia } }, create: { anuncioRefId: id, dia, visitas: v.visitas }, update: { visitas: v.visitas } });
  }
}

export type ResumoAnalise = { anuncios: number; ganhando: number; perdendo: number; sugestoes: number; erros: string[]; mudancas: Mudanca[] };

/** Analisa os anúncios (todos os no ar e pausados, ou só `ids`). Traz os dados atuais da API antes. */
export async function analisarAnuncios(canal: CanalMotor, deps: DepsMotor & { ids?: string[] } = {}): Promise<ResumoAnalise> {
  const c = info(canal);
  const r = await integracao(canal);
  if (!r?.refreshTokenCifrado) throw new MarketplaceError(`${oCanal(c)} não está conectado`);
  return naLoja(r.empresaId, async () => {
    const agora = deps.agora ?? new Date();
    const hoje = diaIso(agora);
    const desde = new Date(agora.getTime() - 30 * 86400_000);
    if (!deps.ids) await prisma.integracaoMarketplace.update({ where: { id: canal }, data: { ultimaAnaliseEm: agora, ultimaAnaliseMsg: "Analisando os anúncios…" } });
    // dados atuais (preço, estoque, situação) direto da API; a análise de um só não refaz a lista inteira
    const antes = new Map((await prisma.anuncioMarketplace.findMany({ where: { canal }, select: { id: true, estoqueCanal: true } })).map((a) => [a.id, a.estoqueCanal]));
    if (!deps.ids) await importarAnuncios(canal, deps);
    if (!deps.ids) await gravarVisitas(canal, desde, agora, deps);
    const vendas = await vendasPorDia(canal, desde);
    const fixos = await fixosDoCanal(canal, r);
    const minima = Number(r.margemMinimaPct);
    const anuncios = await prisma.anuncioMarketplace.findMany({ where: { canal, ...(deps.ids ? { id: { in: deps.ids } } : { status: { in: ["active", "paused"] } }) }, orderBy: { anuncioId: "asc" } });
    const res: ResumoAnalise = { anuncios: 0, ganhando: 0, perdendo: 0, sugestoes: 0, erros: [], mudancas: [] };
    for (const a of anuncios) {
      try {
        const venDia = vendas.get(`${a.anuncioId}|${a.variacaoId}`) ?? new Map<string, number>();
        const metricas = await prisma.anuncioMetrica.findMany({ where: { anuncioRefId: a.id, dia: { gte: new Date(`${diaIso(desde)}T00:00:00Z`) } } });
        const visDia = new Map(metricas.map((m) => [m.dia.toISOString().slice(0, 10), m.visitas]));
        const soma = (m: Map<string, number>, de: number, ate: number) => {
          let s = 0;
          for (let d = de; d < ate; d++) s += m.get(diaIso(new Date(agora.getTime() - d * 86400_000))) ?? 0;
          return s;
        };
        const temVisitas = c.recursos.visitas && metricas.some((m) => m.visitas > 0);
        const visitas30 = temVisitas ? soma(visDia, 0, 30) : 0, visitas7 = temVisitas ? soma(visDia, 0, 7) : 0, visitasAnt7 = temVisitas ? soma(visDia, 7, 14) : 0;
        const vendas30 = soma(venDia, 0, 30), vendas7 = soma(venDia, 0, 7), vendasAnt7 = soma(venDia, 7, 14);
        const precoAtual = Number(a.preco ?? 0);
        let margemPct: number | null = null, tarifa: number | null = null;
        let precoSugerido: number | null = null, margemSugerida: number | null = null, sugestaoMotivo: string | null = null;
        if (precoAtual > 0) {
          const custo = a.produtoId ? await custoDoProduto(a.produtoId) : 0;
          const cc = custosCanal(precoAtual, { ...fixos, custo });
          tarifa = cc.tarifa;
          if (a.produtoId) {
            margemPct = cc.margemPct;
            if (a.status === "active" && cc.margemPct < minima && custo > 0) {
              const alvo = precoParaMargemCanal(minima, { ...fixos, custo });
              if (alvo && alvo.preco > precoAtual) {
                precoSugerido = alvo.preco; margemSugerida = alvo.custos.margemPct;
                sugestaoMotivo = `Margem de ${cc.margemPct.toFixed(1)}% a ${brl(precoAtual)}, abaixo da mínima de ${minima}%. A ${brl(alvo.preco)} a margem fica em ${alvo.custos.margemPct.toFixed(1)}%.`;
              }
            }
          }
        }
        // sem visitas da API: a tendência sai só das vendas (a classificação usa vendas quando não há visitas)
        const cl = classificarAnuncio({
          status: a.status ?? "active", catalogoStatus: null, precoVencedor: null, precoParaGanhar: null, marketplace: c.nome,
          visitas30, visitas7, visitasAnt7, vendas30, vendas7, vendasAnt7, margemPct, margemMinima: minima,
        });
        // canal sem visitas na API: tira as visitas do texto (ficariam sempre em 0)
        if (!temVisitas) cl.motivo = cl.motivo.replace(/ e visitas \d+ × \d+/, "").replace(/^0 visita\(s\) e nenhuma venda em 30 dias[^.]*\./, "Nenhuma venda em 30 dias.");
        if (cl.desempenho === "PAUSADO") cl.motivo = cl.motivo.replace(/Pausado no [^(]+\(/, `Pausado ${noCanal(c)} (`);
        if (cl.desempenho === "GANHANDO") res.ganhando++;
        if (cl.desempenho === "PERDENDO" || cl.desempenho === "PREJUIZO") res.perdendo++;
        await prisma.anuncioMarketplace.update({
          where: { id: a.id },
          data: {
            visitas30: temVisitas ? visitas30 : null, visitas7: temVisitas ? visitas7 : null, visitasAnt7: temVisitas ? visitasAnt7 : null, vendas30, vendas7, vendasAnt7,
            tarifaVenda: tarifa != null ? D(tarifa) : null, freteVendedor: D(0), desempenho: cl.desempenho, motivo: cl.motivo, analisadoEm: agora, erro: null,
            precoSugerido: precoSugerido != null ? D(precoSugerido) : null, margemSugerida: margemSugerida != null ? D(margemSugerida) : null, sugestaoMotivo,
          },
        });
        if (precoSugerido != null) res.sugestoes++;
        if (a.analisadoEm && cl.desempenho === "PREJUIZO" && a.desempenho !== "PREJUIZO") res.mudancas.push({ anuncioId: a.anuncioId, titulo: a.titulo, tipo: "PREJUIZO", detalhe: `margem ${margemPct?.toFixed(1)}% a ${brl(precoAtual)}` });
        const antesEst = antes.get(a.id);
        if ((a.status === "active" || a.status === "paused") && a.estoqueCanal === 0 && antesEst != null && antesEst > 0) res.mudancas.push({ anuncioId: a.anuncioId, titulo: a.titulo, tipo: "ESTOQUE", detalhe: `zerou ${noCanal(c)}` });
        // foto diária das vendas (e do preço de hoje)
        for (let d = 0; d < 30; d++) {
          const dia = diaIso(new Date(agora.getTime() - d * 86400_000));
          const s = venDia.get(dia) ?? 0;
          if (!s && d > 0) continue;
          const chave = new Date(`${dia}T00:00:00Z`);
          const data = { vendas: s, ...(dia === hoje ? { preco: precoAtual ? D(precoAtual) : null } : {}) };
          await prisma.anuncioMetrica.upsert({ where: { anuncioRefId_dia: { anuncioRefId: a.id, dia: chave } }, create: { anuncioRefId: a.id, dia: chave, ...data }, update: data });
        }
        res.anuncios++;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        res.erros.push(`${a.anuncioId}: ${msg}`);
        await prisma.anuncioMarketplace.update({ where: { id: a.id }, data: { erro: msg } });
      }
    }
    if (!deps.ids) {
      await prisma.integracaoMarketplace.update({
        where: { id: canal },
        data: { ultimaAnaliseEm: agora, ultimaAnaliseMsg: `${res.anuncios} anúncio(s) analisado(s): ${res.ganhando} ganhando, ${res.perdendo} perdendo${res.erros.length ? `, ${res.erros.length} erro(s): ${res.erros[0]}` : ""}` },
      });
    }
    return res;
  });
}

// ---------- estoque

/** Disponível do produto na empresa do marketplace (físico − reservado, sem os carros), inteiro e sem negativo. */
export async function disponivel(produtoId: string) {
  const r = await prisma.$transaction((tx) => resumoProduto(tx, produtoId));
  return Math.max(0, Math.floor(r.disponivel));
}

export type ResumoEstoque = { conferidos: number; enviados: number; erros: string[] };

/** Manda o estoque do MXERP para os anúncios ligados a produtos que controlam estoque, só quando mudou. */
export async function sincronizarEstoque(canal: CanalMotor, deps: DepsMotor & { forcar?: boolean } = {}): Promise<ResumoEstoque | { ignorado: string }> {
  const r = await integracao(canal);
  if (!r?.refreshTokenCifrado || !r.ativo) return { ignorado: `${info(canal).nome} não conectado` };
  if (!r.sincronizarEstoque && !deps.forcar) return { ignorado: "envio de estoque desligado" };
  return naLoja(r.empresaId, async () => {
    const cx = await conexao(canal, deps);
    const anuncios = await prisma.anuncioMarketplace.findMany({ where: { canal, produtoId: { not: null }, status: { in: ["active", "paused"] }, produto: { controlaEstoque: true } } });
    const res: ResumoEstoque = { conferidos: 0, enviados: 0, erros: [] };
    for (const a of anuncios) {
      res.conferidos++;
      try {
        const qtd = await disponivel(a.produtoId!);
        if (qtd === a.estoqueCanal && qtd === a.estoqueEnviado && !deps.forcar) continue;
        await adaptador(canal).enviarEstoque(cx, a, qtd);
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

/** Troca o preço ou pausa/reativa um anúncio. O motivo de uma falha fica na própria linha da lista. */
export async function alterarAnuncio(id: string, mudar: { preco?: number; status?: "active" | "paused" }, deps: DepsMotor = {}) {
  const a = await prisma.anuncioMarketplace.findUniqueOrThrow({ where: { id } });
  try {
    const canal = a.canal as CanalMotor;
    if (!info(canal)) throw new MarketplaceError("Este anúncio não é deste marketplace");
    const cx = await conexao(canal, deps);
    if (mudar.preco != null) {
      if (!(mudar.preco > 0)) throw new MarketplaceError("Informe um preço maior que zero");
      await adaptador(canal).alterarPreco(cx, a, Math.round(mudar.preco * 100) / 100);
      await prisma.anuncioMarketplace.update({ where: { id }, data: { preco: D(mudar.preco), erro: null } });
    }
    if (mudar.status) {
      await adaptador(canal).pausar(cx, a.anuncioId, mudar.status === "paused", a.preco != null ? Number(a.preco) : undefined, a.variacaoId);
      await prisma.anuncioMarketplace.updateMany({ where: { canal, anuncioId: a.anuncioId }, data: { status: mudar.status } });
    }
  } catch (e) {
    await prisma.anuncioMarketplace.update({ where: { id }, data: { erro: `${mudar.preco != null ? "Preço não alterado" : "Situação não alterada"}: ${e instanceof Error ? e.message : String(e)}` } });
    throw e;
  }
}

/** Aplica a sugestão de preço da análise. Só é chamada depois da confirmação na tela. */
export async function aplicarSugestao(id: string, deps: DepsMotor = {}) {
  const a = await prisma.anuncioMarketplace.findUniqueOrThrow({ where: { id } });
  if (a.precoSugerido == null) throw new MarketplaceError("Este anúncio não tem sugestão de preço: analise de novo");
  const p = Number(a.precoSugerido);
  await alterarAnuncio(id, { preco: p }, deps);
  await prisma.anuncioMarketplace.update({ where: { id }, data: { precoSugerido: null, margemSugerida: null, sugestaoMotivo: `Preço alterado para ${brl(p)} pela sugestão.` } });
  return p;
}

// ---------- publicação

export type ProdutoParaPublicar = {
  id: string; codigo: string; nome: string; descricao: string; gtin: string | null; ncm: string | null; cest: string | null; origem: number;
  precoVenda: number; custo: number; disponivel: number; fotos: number; marca: string;
  pesoKg: number; medidas: { altura: number; largura: number; comprimento: number } | null; publicado: { anuncioId: string; permalink: string | null }[];
};

/** Lê o produto com o que a publicação precisa. */
export async function produtoParaPublicar(canal: CanalMotor, produtoId: string): Promise<ProdutoParaPublicar> {
  const r = await integracao(canal);
  return naLoja(r?.empresaId ?? null, async () => {
    const p = await prisma.produto.findUniqueOrThrow({
      where: { id: produtoId },
      select: {
        id: true, codigo: true, nome: true, descricao: true, gtin: true, ncm: true, cest: true, origem: true, precoVenda: true, camposExtras: true, peso: true, pesoBruto: true, altura: true, largura: true, comprimento: true,
        anunciosMarketplace: { where: { canal, ...NAO_ENCERRADO }, select: { anuncioId: true, permalink: true } },
      },
    });
    const campos = await prisma.campoExtra.findMany({ where: { entidade: "PRODUTO" }, select: { id: true, nome: true } });
    const ce = (p.camposExtras ?? {}) as Record<string, string>;
    const marca = campos.find((x) => /^marca$/i.test(x.nome));
    const m = { altura: cm(Number(p.altura ?? 0)), largura: cm(Number(p.largura ?? 0)), comprimento: cm(Number(p.comprimento ?? 0)) };
    return {
      id: p.id, codigo: p.codigo, nome: p.nome, descricao: p.descricao ?? "", gtin: p.gtin?.trim() || null, ncm: p.ncm?.replace(/\D/g, "") || null, cest: p.cest?.replace(/\D/g, "") || null,
      origem: p.origem, precoVenda: Number(p.precoVenda), custo: await custoDoProduto(p.id), disponivel: await disponivel(p.id),
      fotos: await prisma.anexo.count({ where: { entidade: "FOTO_PRODUTO", entidadeId: p.id } }), marca: marca ? String(ce[marca.id] ?? "").trim() : "",
      pesoKg: Number(p.pesoBruto ?? 0) || Number(p.peso ?? 0), medidas: m.altura && m.largura && m.comprimento ? m : null,
      publicado: p.anunciosMarketplace.map((a) => ({ anuncioId: a.anuncioId, permalink: a.permalink })),
    };
  });
}

export async function sugerirCategorias(canal: CanalMotor, titulo: string, deps: DepsMotor = {}): Promise<CategoriaNorm[]> {
  const ad = adaptador(canal);
  if (!ad.categorias) throw new MarketplaceError(`${oCanal(info(canal))} não deixa publicar pela API`);
  return ad.categorias(await conexao(canal, deps), titulo);
}

export async function atributosCategoria(canal: CanalMotor, categoriaId: string, deps: DepsMotor = {}): Promise<AtributoNorm[]> {
  const ad = adaptador(canal);
  if (!ad.atributos) return [];
  return (await ad.atributos(await conexao(canal, deps), categoriaId)).sort((a, b) => Number(b.obrigatorio) - Number(a.obrigatorio));
}

/** Atributos obrigatórios sem valor (o que impede a publicação). */
export const faltando = (attrs: AtributoNorm[], d: Pick<DadosPublicar, "atributos">) => attrs.filter((a) => a.obrigatorio && !d.atributos[a.id]?.trim()).map((a) => a.nome);

/** Publica um produto. Devolve o anúncio criado (já ligado ao produto). */
export async function publicarProduto(canal: CanalMotor, d: DadosPublicar & { produtoId: string }, deps: DepsMotor = {}) {
  const c = info(canal);
  const ad = adaptador(canal);
  if (!ad.publicar) throw new MarketplaceError(`${oCanal(c)} não deixa publicar pela API`);
  const r = await integracao(canal);
  if (!r?.refreshTokenCifrado) throw new MarketplaceError(`${oCanal(c)} não está conectado`);
  if (!d.titulo.trim()) throw new MarketplaceError("Informe o título do anúncio");
  if (!d.categoriaId) throw new MarketplaceError("Escolha a categoria do anúncio");
  if (!(d.preco > 0)) throw new MarketplaceError("Informe o preço");
  const p = await produtoParaPublicar(canal, d.produtoId);
  if (p.publicado.length) throw new MarketplaceError(`O produto ${p.codigo} já tem anúncio ${noCanal(c)} (${p.publicado.map((x) => x.anuncioId).join(", ")})`);
  if (!p.fotos) throw new MarketplaceError(`O produto ${p.codigo} não tem foto: cadastre ao menos uma em Produtos › editar › Fotos`);
  if (!(p.pesoKg > 0)) throw new MarketplaceError(`O produto ${p.codigo} está sem peso: cadastre o peso (kg) no produto`);
  if (d.quantidade < 1) throw new MarketplaceError(`O produto ${p.codigo} está sem estoque disponível`);
  const cx = await conexao(canal, deps);
  const attrs = await atributosCategoria(canal, d.categoriaId, deps).catch(() => [] as AtributoNorm[]);
  const falta = faltando(attrs, d);
  if (falta.length) throw new MarketplaceError(`Falta preencher: ${falta.join(", ")}`);
  const fotos = (await prisma.anexo.findMany({ where: { entidade: "FOTO_PRODUTO", entidadeId: p.id }, orderBy: { ordem: "asc" }, take: 9 }))
    .map((f) => ({ id: f.id, nome: f.nome || "foto.jpg", tipo: f.tipo || "image/jpeg", dados: new Uint8Array(f.dados) }));
  const novo = await ad.publicar(cx, d, { ...p, fotos }, attrs);
  // traz o anúncio criado (com as variações/SKU) e liga ao produto
  const lista = (await ad.anuncios(cx).catch(() => [] as AnuncioNorm[])).filter((a) => a.anuncioId === novo.anuncioId);
  const base: AnuncioNorm = { anuncioId: novo.anuncioId, variacaoId: "", titulo: d.titulo, sku: p.codigo, status: novo.status ?? "under_review", preco: d.preco, estoque: Math.floor(d.quantidade) };
  const gravados = [];
  for (const a of lista.length ? lista : [base]) gravados.push(await gravarAnuncio(canal, a, { produtoId: p.id, publicadoPeloErp: true, estoqueEnviado: Math.floor(d.quantidade) }));
  return gravados[0];
}

/**
 * Publicação de um produto no lote, sem tela: categoria = a 1ª sugerida, preço = o maior entre o preço de venda e o
 * da margem mínima, quantidade = disponível, descrição do cadastro. Categoria com dado obrigatório fica de fora.
 */
export async function publicarAutomatico(canal: CanalMotor, produtoId: string, deps: DepsMotor = {}): Promise<{ ok: boolean; mensagem: string }> {
  const r = await integracao(canal);
  const p = await produtoParaPublicar(canal, produtoId);
  try {
    if (p.publicado.length) return { ok: false, mensagem: `${p.codigo}: já anunciado` };
    if (info(canal).categoriaPorBusca) return { ok: false, mensagem: `${p.codigo}: ${oCanal(info(canal))} não sugere categoria; publique pelo Revisar e escolha a categoria` };
    const [cat] = await sugerirCategorias(canal, p.nome, deps);
    if (!cat) return { ok: false, mensagem: `${p.codigo}: o marketplace não sugeriu categoria; publique pelo Revisar` };
    const fixos = await fixosDoCanal(canal, r);
    const alvo = p.custo > 0 ? precoParaMargemCanal(Number(r?.margemMinimaPct ?? 10), { ...fixos, custo: p.custo }) : null;
    const precoFinal = Math.max(p.precoVenda, alvo?.preco ?? 0);
    const a = await publicarProduto(canal, { produtoId, titulo: p.nome, categoriaId: cat.id, preco: precoFinal, quantidade: p.disponivel, descricao: p.descricao || p.nome, atributos: {} }, deps);
    return { ok: true, mensagem: `${p.codigo}: publicado (${a.anuncioId}) a ${brl(precoFinal)}` };
  } catch (e) {
    return { ok: false, mensagem: `${p.codigo}: ${e instanceof Error ? e.message : String(e)}` };
  }
}
