import { prisma } from "@/lib/db";
import { naLoja } from "@/lib/empresa/loja";
import { ClienteML, MercadoLivreError, integracaoML, type DepsML } from "./mercadolivre";
import { gravarItemML, disponivelParaML, type ItemML } from "./anunciosML";
import { custoDoProduto, medidasDoProduto, precoParaMargem } from "./custosML";
import { FRETE_GRATIS_A_PARTIR } from "./custosCalc";
import { CANAL_ML, NAO_ENCERRADO } from "./tipos";

/**
 * Publicação de anúncios no Mercado Livre a partir do cadastro do produto.
 *
 *  - Categoria: o preditor do Mercado Livre (domain_discovery) pelo nome do produto; a pessoa pode trocar.
 *  - Atributos obrigatórios da categoria: GTIN e SKU saem do cadastro; marca e modelo dos campos extras do produto
 *    chamados "Marca"/"Modelo" (se existirem); o resto a pessoa preenche na tela. Na publicação em lote, produto com
 *    atributo obrigatório faltando não é publicado: volta com "falta: Marca" e um link para revisar.
 *  - Fotos: as do cadastro do produto (até 10), enviadas ao Mercado Livre.
 *  - Preço: o informado ou, sem ele, o que dá a margem mínima da configuração (tarifa, frete e imposto inclusos),
 *    nunca abaixo do preço de venda do MXERP.
 *  - Estoque: o disponível na empresa do Mercado Livre. O anúncio já nasce ligado ao produto (vendas viram venda e o
 *    estoque é sincronizado, se ligado na configuração).
 *  - Conta no modelo novo do Mercado Livre ("user products", marca user_product_seller): vai family_name em vez de title.
 */

export type CategoriaSugerida = { id: string; nome: string; dominio: string };
export type AtributoCategoria = { id: string; nome: string; tipo: string; obrigatorio: boolean; valores: { id: string; nome: string }[]; unidades: string[]; dica?: string };

export async function sugerirCategorias(ml: ClienteML, titulo: string): Promise<CategoriaSugerida[]> {
  const r = await ml.get<{ category_id: string; category_name: string; domain_name: string }[]>(`/sites/MLB/domain_discovery/search?limit=5&q=${encodeURIComponent(titulo)}`);
  return r.map((x) => ({ id: x.category_id, nome: x.category_name, dominio: x.domain_name }));
}

type AtributoApi = { id: string; name: string; value_type: string; tags?: Record<string, boolean>; values?: { id: string; name: string }[]; allowed_units?: { id: string; name: string }[]; tooltip?: string; hint?: string };

/** Atributos que a categoria exige (required, catalog_required ou conditional_required), menos os que o sistema preenche. */
export async function atributosObrigatorios(ml: ClienteML, categoriaId: string): Promise<AtributoCategoria[]> {
  const r = await ml.get<AtributoApi[]>(`/categories/${categoriaId}/attributes`);
  return r
    .filter((a) => (a.tags?.required || a.tags?.catalog_required || a.tags?.conditional_required) && !a.tags?.read_only && !a.tags?.hidden)
    .map((a) => ({
      id: a.id, nome: a.name, tipo: a.value_type, obrigatorio: !!(a.tags?.required || a.tags?.catalog_required),
      valores: (a.values ?? []).slice(0, 300).map((v) => ({ id: v.id, nome: v.name })), unidades: (a.allowed_units ?? []).map((u) => u.name), dica: a.hint ?? a.tooltip,
    }));
}

/** Atributos que o sistema mesmo preenche: SKU sempre; GTIN se houver; marca/modelo dos campos extras. */
const AUTOMATICOS = new Set(["SELLER_SKU", "GTIN", "EMPTY_GTIN_REASON", "ITEM_CONDITION"]);

export type ProdutoParaPublicar = {
  id: string; codigo: string; nome: string; descricao: string; gtin: string | null; precoVenda: number; custo: number; disponivel: number;
  fotos: number; marca: string; modelo: string; medidas: ReturnType<typeof medidasDoProduto>; publicado: { anuncioId: string; permalink: string | null }[];
};

/** Lê o produto com o que a publicação precisa (marca/modelo dos campos extras com esses nomes). */
export async function produtoParaPublicar(produtoId: string): Promise<ProdutoParaPublicar> {
  const r = await integracaoML();
  return naLoja(r?.empresaId ?? null, async () => {
    const p = await prisma.produto.findUniqueOrThrow({
      where: { id: produtoId },
      select: { id: true, codigo: true, nome: true, descricao: true, gtin: true, precoVenda: true, camposExtras: true, peso: true, pesoBruto: true, altura: true, largura: true, comprimento: true, anunciosMarketplace: { where: { canal: CANAL_ML, ...NAO_ENCERRADO }, select: { anuncioId: true, permalink: true } } },
    });
    const campos = await prisma.campoExtra.findMany({ where: { entidade: "PRODUTO" }, select: { id: true, nome: true } });
    const ce = (p.camposExtras ?? {}) as Record<string, string>;
    const campo = (re: RegExp) => { const c = campos.find((x) => re.test(x.nome)); return c ? String(ce[c.id] ?? "").trim() : ""; };
    return {
      id: p.id, codigo: p.codigo, nome: p.nome, descricao: p.descricao ?? "", gtin: p.gtin?.trim() || null, precoVenda: Number(p.precoVenda), custo: await custoDoProduto(p.id),
      disponivel: await disponivelParaML(p.id), fotos: await prisma.anexo.count({ where: { entidade: "FOTO_PRODUTO", entidadeId: p.id } }),
      marca: campo(/^marca$/i), modelo: campo(/^modelo$/i), medidas: medidasDoProduto(p),
      publicado: p.anunciosMarketplace.map((a) => ({ anuncioId: a.anuncioId, permalink: a.permalink })),
    };
  });
}

export type DadosPublicacao = {
  produtoId: string; titulo: string; categoriaId: string; tipo: string; preco: number; quantidade: number; condicao: "new" | "used";
  garantia: string; descricao: string; atributos: Record<string, string>; freteGratis?: boolean;
};

/** Monta o corpo do POST /items (separado para os testes conferirem). */
export function corpoAnuncio(d: DadosPublicacao, p: Pick<ProdutoParaPublicar, "codigo" | "gtin">, fotos: string[], modeloNovo: boolean, attrsApi: AtributoCategoria[]) {
  const titulo = d.titulo.trim().slice(0, 60);
  const porId = new Map(attrsApi.map((a) => [a.id, a]));
  const attributes: { id: string; value_id?: string; value_name?: string }[] = [{ id: "SELLER_SKU", value_name: p.codigo }];
  if (p.gtin) attributes.push({ id: "GTIN", value_name: p.gtin });
  else if (porId.has("GTIN") || porId.has("EMPTY_GTIN_REASON")) attributes.push({ id: "EMPTY_GTIN_REASON", value_id: "17055160" }); // "O produto não tem código cadastrado"
  for (const [id, valor] of Object.entries(d.atributos)) {
    if (!valor?.trim() || AUTOMATICOS.has(id)) continue;
    const a = porId.get(id);
    const v = a?.valores.find((x) => x.id === valor || x.nome.toLowerCase() === valor.trim().toLowerCase());
    attributes.push(v ? { id, value_id: v.id } : { id, value_name: valor.trim() });
  }
  return {
    ...(modeloNovo ? { family_name: titulo } : { title: titulo }),
    category_id: d.categoriaId, price: Math.round(d.preco * 100) / 100, currency_id: "BRL", available_quantity: Math.max(1, Math.floor(d.quantidade)),
    buying_mode: "buy_it_now", listing_type_id: d.tipo, condition: d.condicao,
    pictures: fotos.map((id) => ({ id })), attributes,
    sale_terms: d.garantia.trim() ? [{ id: "WARRANTY_TYPE", value_name: "Garantia do vendedor" }, { id: "WARRANTY_TIME", value_name: d.garantia.trim() }] : [],
    shipping: { mode: "me2", local_pick_up: false, free_shipping: d.freteGratis ?? d.preco >= FRETE_GRATIS_A_PARTIR },
  };
}

/** Atributos obrigatórios sem valor (o que impede a publicação). */
export function faltando(attrsApi: AtributoCategoria[], d: Pick<DadosPublicacao, "atributos">, p: Pick<ProdutoParaPublicar, "gtin">) {
  return attrsApi.filter((a) => a.obrigatorio && !AUTOMATICOS.has(a.id) && !(a.id === "GTIN" && p.gtin) && !d.atributos[a.id]?.trim()).map((a) => a.nome);
}

async function enviarFotos(ml: ClienteML, produtoId: string) {
  const fotos = await prisma.anexo.findMany({ where: { entidade: "FOTO_PRODUTO", entidadeId: produtoId }, orderBy: { ordem: "asc" }, take: 10 });
  const ids: string[] = [];
  for (const f of fotos) {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(f.dados)], { type: f.tipo || "image/jpeg" }), f.nome || "foto.jpg");
    const r = await ml.enviar("POST", "/pictures/items/upload", form);
    if (r.status >= 200 && r.status < 300) ids.push((JSON.parse(r.corpo) as { id: string }).id);
  }
  return ids;
}

/** Publica um produto. Devolve o anúncio criado (já ligado ao produto). */
export async function publicarProdutoML(d: DadosPublicacao, deps: DepsML = {}) {
  const r = await integracaoML();
  if (!r?.refreshTokenCifrado) throw new MercadoLivreError("O Mercado Livre não está conectado (Vendas › Marketplaces › Mercado Livre)");
  if (!d.titulo.trim()) throw new MercadoLivreError("Informe o título do anúncio");
  if (!d.categoriaId) throw new MercadoLivreError("Escolha a categoria do anúncio");
  if (!(d.preco > 0)) throw new MercadoLivreError("Informe o preço");
  const p = await produtoParaPublicar(d.produtoId);
  if (p.publicado.length) throw new MercadoLivreError(`O produto ${p.codigo} já tem anúncio no Mercado Livre (${p.publicado.map((x) => x.anuncioId).join(", ")})`);
  if (!p.fotos) throw new MercadoLivreError(`O produto ${p.codigo} não tem foto: o Mercado Livre exige ao menos uma. Cadastre em Produtos › editar › Fotos`);
  if (d.quantidade < 1) throw new MercadoLivreError(`O produto ${p.codigo} está sem estoque disponível`);
  const ml = await ClienteML.criar(deps);
  const attrsApi = await atributosObrigatorios(ml, d.categoriaId);
  const falta = faltando(attrsApi, d, p);
  if (falta.length) throw new MercadoLivreError(`Falta preencher: ${falta.join(", ")}`);
  const eu = await ml.get<{ tags?: string[] }>("/users/me");
  const modeloNovo = !!eu.tags?.includes("user_product_seller");
  const fotos = await enviarFotos(ml, p.id);
  if (!fotos.length) throw new MercadoLivreError("O Mercado Livre não aceitou as fotos do produto (use JPG ou PNG de pelo menos 500 px)");
  const item = await ml.enviarOk<ItemML>("POST", "/items", corpoAnuncio(d, p, fotos, modeloNovo, attrsApi));
  if (d.descricao.trim()) {
    const resp = await ml.enviar("POST", `/items/${item.id}/description`, { plain_text: d.descricao.trim().slice(0, 50000) });
    if (resp.status >= 300) await prisma.anuncioMarketplace.updateMany({ where: { anuncioId: item.id }, data: { erro: "Anúncio publicado, mas a descrição não foi aceita: edite no Mercado Livre" } });
  }
  const [a] = await gravarItemML({ ...item, title: item.title ?? d.titulo }, { produtoId: p.id, publicadoPeloErp: true, estoqueEnviado: Math.floor(d.quantidade) });
  return a;
}

export type ResultadoLote = { ok: boolean; mensagem: string };

/**
 * Publicação de um produto no lote, sem tela: categoria = a 1ª do preditor, preço = o maior entre o preço de venda e o
 * da margem mínima, quantidade = disponível, garantia 90 dias, descrição do cadastro.
 */
export async function publicarAutomaticoML(produtoId: string, deps: DepsML = {}): Promise<ResultadoLote> {
  const r = await integracaoML();
  const p = await produtoParaPublicar(produtoId);
  try {
    if (p.publicado.length) return { ok: false, mensagem: `${p.codigo}: já anunciado` };
    const ml = await ClienteML.criar(deps);
    const [cat] = await sugerirCategorias(ml, p.nome);
    if (!cat) return { ok: false, mensagem: `${p.codigo}: o Mercado Livre não sugeriu categoria; publique pela tela` };
    const tipo = r?.tipoAnuncioPadrao ?? "gold_special";
    const minimo = p.custo > 0 ? (await precoParaMargem(ml, { custo: p.custo, margemPct: Number(r?.margemMinimaPct ?? 10), tipo, categoriaId: cat.id, medidas: p.medidas, precoInicial: p.precoVenda || p.custo * 2 })).preco : 0;
    const preco = Math.max(p.precoVenda, minimo);
    const atributos: Record<string, string> = {};
    if (p.marca) atributos.BRAND = p.marca;
    if (p.modelo) atributos.MODEL = p.modelo;
    const a = await publicarProdutoML({ produtoId, titulo: p.nome, categoriaId: cat.id, tipo, preco, quantidade: p.disponivel, condicao: "new", garantia: "90 dias", descricao: p.descricao || p.nome, atributos }, deps);
    return { ok: true, mensagem: `${p.codigo}: publicado (${a.anuncioId}) a ${preco.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}` };
  } catch (e) {
    return { ok: false, mensagem: `${p.codigo}: ${e instanceof Error ? e.message : String(e)}` };
  }
}
