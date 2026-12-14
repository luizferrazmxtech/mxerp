import { randomBytes, timingSafeEqual } from "node:crypto";
import { Prisma, type IntegracaoMarketplace } from "@prisma/client";
import { prisma } from "@/lib/db";
import { naLoja, LOJA_ATUAL } from "@/lib/empresa/loja";
import { cifrar, decifrar } from "@/lib/seguranca/segredos";
import { diaSP } from "@/lib/datas";
import { garantirPadroes } from "@/lib/financeiro/padroes";
import { alterarSituacaoPedido, salvarPedido } from "@/lib/vendas/pedidos";
import type { DadosOrcamento, LinhaProduto } from "@/lib/orcamentos/tipos";
import { produtoPorSku, situacaoCancelada, situacaoDaVenda, type TransporteHttp } from "../mercadolivre";
import type { EtapaPedido } from "../tipos";
import { BINARIO, MarketplaceError, type Conexao, type DepsMotor, type ItemNorm, type PedidoNorm, type RepasseNorm, type Tokens } from "./adaptador";
import { CANAIS, LISTA_CANAIS, doCanal, faixasDe, faixasTexto, noCanal, oCanal, type CanalMotor, type FaixaTarifa, type InfoCanal } from "./canais";
import { adaptador } from "./registro";

/**
 * Motor dos marketplaces (TikTok Shop e os próximos). Mesmas regras do Mercado Livre e da Shopee:
 *
 *  1. Conexão: app do próprio Luiz no marketplace (id + segredo, cifrados no banco). Token renovado sozinho.
 *  2. Pedido pago → venda na situação configurada, com uma conta a receber do valor dos itens que vence na previsão do
 *     repasse ("dias até o repasse" depois do pagamento), na forma e conta do marketplace (criadas sozinhas).
 *     Produto ligado pelo vínculo salvo na tela ou pelo SKU (= código, código de barras ou código da variação).
 *  3. Repasse liberado (extrato da API): a conta a receber é baixada na conta do marketplace na data do repasse e a
 *     diferença para o valor repassado vira uma conta paga de "Tarifas de marketplace".
 *  4. Pedido cancelado antes do repasse → a venda vai para a situação de cancelamento. Depois do repasse, só avisa.
 *  NF-e e etiqueta continuam manuais (decisão do Luiz). Mudar preço, promoção e devolução só com confirmação na tela.
 *
 * Tudo roda na empresa (CNPJ) ligada ao marketplace: as vendas, o financeiro e o estoque são dela.
 */

const transporteFetch: TransporteHttp = async (metodo, url, headers, corpo) => {
  const { [BINARIO]: binario, ...h } = headers;
  const r = await fetch(url, { method: metodo, headers: h, body: corpo ?? undefined, signal: AbortSignal.timeout(binario ? 120_000 : 30_000) });
  return { status: r.status, corpo: binario ? Buffer.from(await r.arrayBuffer()).toString("base64") : await r.text() };
};

const D = (v: number) => new Prisma.Decimal(v.toFixed(2));
const arred = (v: number) => Math.round(v * 100) / 100;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const brlTxt = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const diaTxt = (d: Date) => d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
const so = (s: unknown) => String(s ?? "").replace(/\D/g, "");

export const info = (canal: CanalMotor): InfoCanal => CANAIS[canal];

export async function integracao(canal: CanalMotor) {
  return prisma.integracaoMarketplace.findUnique({ where: { id: canal } });
}

export const extrasDe = (r: IntegracaoMarketplace | null): Record<string, string> => {
  const j = r?.extras;
  return j && typeof j === "object" && !Array.isArray(j) ? Object.fromEntries(Object.entries(j as Record<string, unknown>).map(([k, v]) => [k, String(v ?? "")])) : {};
};

/** Faixas da tarifa da configuração (ou as padrão do canal). */
export const faixasDaIntegracao = (canal: CanalMotor, r: IntegracaoMarketplace | null): FaixaTarifa[] => faixasDe(r?.faixasTarifa, info(canal).faixasPadrao);

/** Parâmetros de custo do canal (imposto, embalagem, outros, faixas) para a calculadora e a análise. */
export async function fixosDoCanal(canal: CanalMotor, r?: IntegracaoMarketplace | null) {
  const { impostoPct } = await import("../custosML");
  const integ = r === undefined ? await integracao(canal) : r;
  const imp = await impostoPct(integ);
  return {
    impostoPct: imp.pct, impostoOrigem: integ?.impostoPct != null ? `configuração ${doCanal(info(canal))}` : imp.origem,
    embalagem: Number(integ?.embalagemCusto ?? 0), outrosPct: Number(integ?.outrosCustosPct ?? 0), faixas: faixasDaIntegracao(canal, integ), extra: Number(integ?.tarifaExtraItem ?? 0),
  };
}

// ---------- configuração

export type ConfigCanalTela = {
  canal: CanalMotor; conectado: boolean; ativo: boolean; clientId: string; temSegredo: boolean; extra: string; redirectUri: string; contaId: string | null; contaNome: string | null;
  empresaId: string; contaBancariaId: string; situacaoVendaId: string; formaPagamentoId: string; canalVenda: string;
  importarDesde: string; cancelarAuto: boolean; sincronizarAuto: boolean; webhookToken: string | null;
  ultimaSincEm: Date | null; ultimaSincMsg: string | null; tokenExpiraEm: Date | null;
  impostoPct: string; embalagemCusto: string; outrosCustosPct: string; margemMinimaPct: string; sincronizarEstoque: boolean;
  diasLiberacao: string; faixas: string; tarifaExtraItem: string;
  ultimaAnaliseEm: Date | null; ultimaAnaliseMsg: string | null;
  avisoNumeros: string; avisoAtendimento: boolean; avisoDiario: boolean;
};

export async function configTela(canal: CanalMotor): Promise<ConfigCanalTela> {
  const r = await integracao(canal);
  const c = info(canal);
  const ex = extrasDe(r);
  return {
    canal, conectado: !!r?.refreshTokenCifrado, ativo: r?.ativo ?? true, clientId: r?.clientId ?? "", temSegredo: !!r?.clientSecretCifrado, extra: c.credenciais.extra ? ex[c.credenciais.extra.campo] ?? "" : "",
    redirectUri: r?.redirectUri ?? "", contaId: r?.contaId ?? null, contaNome: r?.contaNome ?? null, empresaId: r?.empresaId ?? "", contaBancariaId: r?.contaBancariaId ?? "",
    situacaoVendaId: r?.situacaoVendaId ?? "", formaPagamentoId: r?.formaPagamentoId ?? "", canalVenda: r?.canalVenda && r.canalVenda !== "Mercado Livre" ? r.canalVenda : c.nome,
    importarDesde: r?.importarDesde ? iso(r.importarDesde) : "", cancelarAuto: r?.cancelarAuto ?? true, sincronizarAuto: r?.sincronizarAuto ?? true,
    webhookToken: r?.webhookToken ?? null, ultimaSincEm: r?.ultimaSincEm ?? null, ultimaSincMsg: r?.ultimaSincMsg ?? null, tokenExpiraEm: r?.tokenExpiraEm ?? null,
    impostoPct: r?.impostoPct != null ? String(Number(r.impostoPct)) : "", embalagemCusto: String(Number(r?.embalagemCusto ?? 0)), outrosCustosPct: String(Number(r?.outrosCustosPct ?? 0)),
    margemMinimaPct: String(Number(r?.margemMinimaPct ?? 10)), sincronizarEstoque: r?.sincronizarEstoque ?? false,
    diasLiberacao: String(r ? r.diasLiberacao : c.diasLiberacaoPadrao), faixas: faixasTexto(faixasDaIntegracao(canal, r)), tarifaExtraItem: String(Number(r?.tarifaExtraItem ?? 0)),
    ultimaAnaliseEm: r?.ultimaAnaliseEm ?? null, ultimaAnaliseMsg: r?.ultimaAnaliseMsg ?? null,
    avisoNumeros: (r?.avisoNumeros ?? []).join(", "), avisoAtendimento: r?.avisoAtendimento ?? true, avisoDiario: r?.avisoDiario ?? true,
  };
}

export type DadosConfigCanal = {
  ativo: boolean; clientId: string; segredo?: string; extra?: string; redirectUri: string; empresaId: string; contaBancariaId: string; situacaoVendaId: string;
  formaPagamentoId: string; canalVenda: string; importarDesde: string; cancelarAuto: boolean; sincronizarAuto: boolean;
  impostoPct?: string; embalagemCusto?: string; outrosCustosPct?: string; margemMinimaPct?: string; sincronizarEstoque?: boolean;
  diasLiberacao?: string; faixas?: string; tarifaExtraItem?: string;
  avisoNumeros?: string; avisoAtendimento?: boolean; avisoDiario?: boolean;
};

const numTxt = (v: string) => { const t = v.trim(); return Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t); };
const numCampo = (v: string | undefined, nome: string, opts: { vazioNulo?: boolean; max?: number } = {}) => {
  if (v == null) return undefined;
  if (!v.trim()) return opts.vazioNulo ? null : new Prisma.Decimal(0);
  const n = numTxt(v);
  if (!Number.isFinite(n) || n < 0 || (opts.max != null && n > opts.max)) throw new MarketplaceError(`Valor inválido em "${nome}"`);
  return new Prisma.Decimal(n);
};

/** "a partir de; %; taxa fixa" por linha → faixas. Linha vazia é ignorada; o resto tem que estar certo. */
export function lerFaixas(txt: string, padrao: FaixaTarifa[]): FaixaTarifa[] {
  const out: FaixaTarifa[] = [];
  for (const linha of txt.split(/\n+/).map((l) => l.trim()).filter(Boolean)) {
    const p = linha.split(";").map((x) => numTxt(x.replace(/[R$%\s]/g, "")));
    if (p.length !== 3 || p.some((x) => !Number.isFinite(x) || x < 0) || p[1] > 100) throw new MarketplaceError(`Faixa de tarifa inválida: "${linha}". Use: a partir de; comissão %; taxa fixa (ex.: 50; 12; 6)`);
    out.push({ de: p[0], pct: p[1], fixa: p[2] });
  }
  if (!out.length) return padrao;
  out.sort((a, b) => a.de - b.de);
  if (out[0].de !== 0) throw new MarketplaceError("A primeira faixa de tarifa tem que começar em 0");
  return out;
}

export async function salvarConfig(canal: CanalMotor, d: DadosConfigCanal) {
  const c = info(canal);
  const atual = await integracao(canal);
  const clientId = d.clientId.trim();
  if (!clientId) throw new MarketplaceError(`Informe o ${c.credenciais.id} do app (${c.credenciais.idAjuda})`);
  const segredo = d.segredo?.trim();
  if (!segredo && !atual?.clientSecretCifrado) throw new MarketplaceError(`Informe o ${c.credenciais.segredo} do app`);
  const extra = d.extra?.trim() ?? "";
  if (c.credenciais.extra?.obrigatorio && !extra) throw new MarketplaceError(`Informe o ${c.credenciais.extra.rotulo} (${c.credenciais.extra.ajuda})`);
  const redirectUri = d.redirectUri.trim();
  if (!c.conexao?.semRedirect && !/^https:\/\/\S+$/.test(redirectUri)) throw new MarketplaceError(`A URL de redirecionamento precisa começar com https:// (a mesma cadastrada no app ${doCanal(c)})`);
  if (!d.importarDesde) throw new MarketplaceError("Informe a partir de quando os pedidos viram venda (os anteriores você já lançou à mão)");
  const exAtual = extrasDe(atual);
  const trocouApp = !!atual && (atual.clientId !== clientId || (c.credenciais.extra ? (exAtual[c.credenciais.extra.campo] ?? "") !== extra : false));
  let numeros: string[] | undefined;
  if (d.avisoNumeros !== undefined) {
    const { numeroWhatsapp } = await import("@/lib/whatsapp/mxchat");
    numeros = [];
    for (const b of d.avisoNumeros.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean)) {
      const n = numeroWhatsapp(b);
      if (!n) throw new MarketplaceError(`Número de WhatsApp inválido para os avisos: "${b}" (use DDD + número)`);
      if (!numeros.includes(n)) numeros.push(n);
    }
  }
  let dias: number | undefined;
  if (d.diasLiberacao !== undefined) {
    dias = Math.round(numTxt(d.diasLiberacao || String(c.diasLiberacaoPadrao)));
    if (!Number.isFinite(dias) || dias < 0 || dias > 90) throw new MarketplaceError("Dias até o repasse: de 0 a 90");
  }
  // trocar de app apaga a conexão e os dados da loja autorizada (o "cipher" do TikTok, por exemplo)
  const extras = { ...(trocouApp ? {} : exAtual), ...(c.credenciais.extra ? { [c.credenciais.extra.campo]: extra } : {}) };
  const dados = {
    ativo: d.ativo, clientId, redirectUri, empresaId: d.empresaId || null, contaBancariaId: d.contaBancariaId || null, situacaoVendaId: d.situacaoVendaId || null,
    formaPagamentoId: d.formaPagamentoId || null, canalVenda: d.canalVenda.trim() || c.nome, importarDesde: new Date(`${d.importarDesde}T00:00:00-03:00`),
    cancelarAuto: d.cancelarAuto, sincronizarAuto: d.sincronizarAuto, extras: extras as Prisma.InputJsonValue,
    ...(d.impostoPct !== undefined ? { impostoPct: numCampo(d.impostoPct, "Imposto", { vazioNulo: true, max: 100 }) } : {}),
    ...(d.embalagemCusto !== undefined ? { embalagemCusto: numCampo(d.embalagemCusto, "Embalagem") as Prisma.Decimal } : {}),
    ...(d.outrosCustosPct !== undefined ? { outrosCustosPct: numCampo(d.outrosCustosPct, "Outros custos", { max: 100 }) as Prisma.Decimal } : {}),
    ...(d.margemMinimaPct !== undefined ? { margemMinimaPct: numCampo(d.margemMinimaPct, "Margem mínima", { max: 100 }) as Prisma.Decimal } : {}),
    ...(d.tarifaExtraItem !== undefined ? { tarifaExtraItem: numCampo(d.tarifaExtraItem, "Taxa extra por item") as Prisma.Decimal } : {}),
    ...(d.faixas !== undefined ? { faixasTarifa: lerFaixas(d.faixas, c.faixasPadrao) as unknown as Prisma.InputJsonValue } : {}),
    ...(dias !== undefined ? { diasLiberacao: dias } : {}),
    ...(d.sincronizarEstoque !== undefined ? { sincronizarEstoque: d.sincronizarEstoque } : {}),
    ...(numeros ? { avisoNumeros: numeros } : {}),
    ...(d.avisoAtendimento !== undefined ? { avisoAtendimento: d.avisoAtendimento } : {}),
    ...(d.avisoDiario !== undefined ? { avisoDiario: d.avisoDiario } : {}),
    ...(segredo ? { clientSecretCifrado: cifrar(segredo) } : {}),
    ...(trocouApp ? { accessTokenCifrado: null, refreshTokenCifrado: null, tokenExpiraEm: null, contaId: null, contaNome: null } : {}),
  };
  await prisma.integracaoMarketplace.upsert({
    where: { id: canal },
    create: { id: canal, tipoAnuncioPadrao: "", ...dados, clientSecretCifrado: cifrar(segredo!), webhookToken: randomBytes(18).toString("base64url"), diasLiberacao: dias ?? c.diasLiberacaoPadrao },
    update: { ...dados, ...(atual?.webhookToken ? {} : { webhookToken: randomBytes(18).toString("base64url") }) },
  });
}

// ---------- conexão

/** Link "Conectar": a pessoa entra na conta de vendedor e autoriza o app. */
export async function linkAutorizacao(canal: CanalMotor) {
  const r = await integracao(canal);
  if (!r) throw new MarketplaceError("Salve a configuração do app antes de conectar");
  const state = randomBytes(12).toString("hex");
  await prisma.integracaoMarketplace.update({ where: { id: canal }, data: { estadoOauth: state } });
  return adaptador(canal).linkAutorizacao({ ...r, estadoOauth: state }, state);
}

async function guardarTokens(canal: CanalMotor, t: Tokens, extra: Prisma.IntegracaoMarketplaceUpdateInput = {}) {
  return prisma.integracaoMarketplace.update({
    where: { id: canal },
    data: { accessTokenCifrado: cifrar(t.access), ...(t.refresh ? { refreshTokenCifrado: cifrar(t.refresh) } : {}), tokenExpiraEm: new Date(Math.max(Date.now() + 60_000, t.expiraEm.getTime() - 5 * 60_000)), ...extra },
  });
}

/** Troca o código de autorização pelos tokens e lê a loja autorizada. */
export async function conectar(canal: CanalMotor, colado: string, deps: DepsMotor = {}) {
  const r = await integracao(canal);
  if (!r) throw new MarketplaceError("Salve a configuração do app antes de conectar");
  const ad = adaptador(canal);
  const { code, state, contaId } = ad.lerRetorno(colado);
  if (state && r.estadoOauth && state !== r.estadoOauth) throw new MarketplaceError("Este código é de um pedido de conexão antigo. Clique em Conectar de novo");
  const transporte = deps.transporte ?? transporteFetch;
  const t = await ad.trocarCodigo(r, code, transporte);
  const r2 = await guardarTokens(canal, t, { estadoOauth: null, ...(contaId ? { contaId } : {}) });
  const c = await abrir(canal, deps, r2, true);
  const loja = await ad.loja(c, contaId);
  await prisma.integracaoMarketplace.update({
    where: { id: canal },
    data: { contaId: loja.contaId, contaNome: loja.contaNome, extras: { ...extrasDe(r2), ...(loja.extras ?? {}) } as Prisma.InputJsonValue },
  });
  return { contaId: loja.contaId, contaNome: loja.contaNome };
}

export async function desconectar(canal: CanalMotor) {
  await prisma.integracaoMarketplace.update({ where: { id: canal }, data: { accessTokenCifrado: null, refreshTokenCifrado: null, tokenExpiraEm: null, estadoOauth: null } });
}

/** Conexão pronta para o adaptador chamar a API (renova o token quando vence). */
async function abrir(canal: CanalMotor, deps: DepsMotor, r0: IntegracaoMarketplace, conectando = false): Promise<Conexao> {
  const transporte = deps.transporte ?? transporteFetch;
  const ad = adaptador(canal);
  const c: Conexao = {
    r: r0, transporte, extras: extrasDe(r0),
    async renovar() {
      try {
        const t = await ad.renovarToken(c.r, decifrar(c.r.refreshTokenCifrado!), transporte);
        c.r = await guardarTokens(canal, t);
      } catch (e) {
        // outro processo pode ter renovado ao mesmo tempo (o refresh antigo deixa de valer): usa o que ele guardou
        const outro = await integracao(canal);
        if (outro?.tokenExpiraEm && outro.accessTokenCifrado && outro.tokenExpiraEm > new Date() && outro.accessTokenCifrado !== c.r.accessTokenCifrado) { c.r = outro; return; }
        throw new MarketplaceError(`Não foi possível renovar o acesso ${doCanal(info(canal))}: ${e instanceof Error ? e.message : String(e)}. Conecte a loja de novo`);
      }
    },
    async token() {
      if (!c.r.accessTokenCifrado || !c.r.tokenExpiraEm || c.r.tokenExpiraEm <= new Date()) {
        if (conectando && c.r.accessTokenCifrado) return decifrar(c.r.accessTokenCifrado);
        await c.renovar();
      }
      return decifrar(c.r.accessTokenCifrado!);
    },
  };
  return c;
}

export async function conexao(canal: CanalMotor, deps: DepsMotor = {}) {
  const r = await integracao(canal);
  if (!r?.refreshTokenCifrado || !r.contaId) throw new MarketplaceError(`${oCanal(info(canal))} não está conectado (Vendas › Marketplaces › ${info(canal).nome})`);
  return abrir(canal, deps, r);
}

// ---------- vínculo anúncio → produto

/** Produto do item: o vínculo salvo na tela, senão o SKU = código, código de barras ou código da variação. */
export async function produtoDoItem(canal: CanalMotor, i: ItemNorm): Promise<string | null> {
  const chave = { canal_anuncioId_variacaoId: { canal, anuncioId: i.anuncioId, variacaoId: i.variacaoId } };
  const salvo = await prisma.anuncioMarketplace.findUnique({ where: chave });
  if (salvo?.produtoId) return salvo.produtoId;
  const produtoId = i.sku ? await produtoPorSku(i.sku) : null;
  const titulo = `${i.titulo}${i.variacao ? ` · ${i.variacao}` : ""}`;
  await prisma.anuncioMarketplace.upsert({
    where: chave,
    create: { canal, anuncioId: i.anuncioId, variacaoId: i.variacaoId, titulo, sku: i.sku, produtoId },
    update: { ...(salvo?.titulo ? {} : { titulo }), sku: i.sku, ...(produtoId ? { produtoId } : {}) },
  });
  return produtoId;
}

// ---------- cliente (comprador)

/** Cliente da venda: pelo CPF/CNPJ, senão o mesmo comprador de um pedido anterior, senão um cadastro novo. */
async function clienteDoComprador(canal: CanalMotor, p: PedidoNorm) {
  const doc = so(p.comprador.documento);
  const documento = doc.length === 11 || doc.length === 14 ? doc : null;
  const usuario = p.comprador.apelido?.trim() || p.comprador.id || null;
  if (documento) {
    const x = await prisma.pessoa.findUnique({ where: { documento }, select: { id: true } });
    if (x) return x.id;
  }
  if (usuario) {
    const anterior = await prisma.pedidoMarketplace.findFirst({ where: { canal, compradorApelido: usuario, vendaId: { not: null } }, orderBy: { dataPedido: "desc" }, select: { vendaId: true } });
    const v = anterior?.vendaId ? await prisma.venda.findUnique({ where: { id: anterior.vendaId }, select: { clienteId: true } }) : null;
    if (v?.clienteId) return v.clienteId;
  }
  const nome = p.comprador.nome?.trim() || usuario || `Comprador ${info(canal).nome}`;
  return prisma.$transaction(async (tx) => {
    const [s] = await tx.$queryRaw<{ valor: number }[]>`INSERT INTO "Sequencia" (chave, valor) VALUES ('CLIENTE', 1) ON CONFLICT (chave) DO UPDATE SET valor = "Sequencia".valor + 1 RETURNING valor`;
    let codigo = s.valor;
    while (await tx.pessoa.findUnique({ where: { codigoCliente: codigo }, select: { id: true } })) codigo++;
    const x = await tx.pessoa.create({
      data: { nome, documento, tipoPessoa: documento?.length === 14 ? "JURIDICA" : "FISICA", cliente: true, codigoCliente: codigo, observacoes: `Comprador ${doCanal(info(canal))}${usuario ? ` (${usuario})` : ""}` },
      select: { id: true },
    });
    return x.id;
  });
}

// ---------- financeiro padrão (na empresa do marketplace)

export async function padroesFinanceiros(r: IntegracaoMarketplace, c: InfoCanal) {
  return prisma.$transaction(async (tx) => {
    await garantirPadroes(tx);
    const conta = r.contaBancariaId ? await tx.contaBancaria.findUnique({ where: { id: r.contaBancariaId } }) : null;
    const forma = r.formaPagamentoId ? await tx.formaPagamento.findUnique({ where: { id: r.formaPagamentoId } }) : null;
    const tarifa = await tx.categoriaFinanceira.upsert({ where: { empresaId_nome_tipo: { empresaId: LOJA_ATUAL, nome: "Tarifas de marketplace", tipo: "PAGAR" } },
      create: { nome: "Tarifas de marketplace", tipo: "PAGAR", grupoDre: "DESPESA_OPERACIONAL", codigo: "2.13" }, update: {},
    });
    await tx.canalVenda.upsert({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: r.canalVenda } }, create: { nome: r.canalVenda, ordem: 52 }, update: {} });
    return {
      contaId: (conta ?? (await tx.contaBancaria.upsert({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: c.nome } }, create: { nome: c.nome }, update: {} }))).id,
      formaId: (forma ?? (await tx.formaPagamento.upsert({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: c.nome } }, create: { nome: c.nome, tPag: "99", diasPrazo: 0 }, update: {} }))).id,
      tarifaId: tarifa.id,
    };
  });
}

// ---------- histórico da venda

export const usuarioCanal = (canal: CanalMotor) => ({ id: "", nome: info(canal).nome });

/** Linha no histórico da venda, assinada pelo marketplace (a tela mostra o selo nessas linhas). Não repete a frase. */
export async function historico(canal: CanalMotor, vendaId: string, descricao: string, situacao?: string | null) {
  const nome = info(canal).nome;
  const ja = await prisma.vendaHistorico.findFirst({ where: { vendaId, descricao, usuarioNome: nome }, select: { id: true } });
  if (!ja) await prisma.vendaHistorico.create({ data: { vendaId, descricao, usuarioNome: nome, situacao: situacao ?? null } });
}

// ---------- processamento de um pedido

type Resultado = { etapa: EtapaPedido; vendaCriada?: boolean; baixado?: boolean; cancelado?: boolean };
/** O que o motor guarda do repasse em PedidoMarketplace.pagamentos. */
type InfoRepasse = { liberado?: boolean; repasse?: number; liberadoEm?: string | null; detalhe?: { rotulo: string; valor: number }[] };
const infoRepasse = (j: unknown): InfoRepasse => (j && !Array.isArray(j) && typeof j === "object" ? (j as InfoRepasse) : {});

const valorItens = (p: PedidoNorm) => arred(p.itens.reduce((s, i) => s + i.precoUnit * i.quantidade, 0));
const nomeItem = (i: ItemNorm) => `${i.titulo}${i.variacao ? ` · ${i.variacao}` : ""}`;

/** Pedido gravado no banco: o que a lista de pedidos e o atendimento mostram (itens, comprador) + o original da API. */
export type DadosPedido = { itens: ItemNorm[]; compradorId: string | null; recado: string | null; original: unknown };
export const dadosPedido = (j: unknown): DadosPedido => {
  const d = (j ?? {}) as Partial<DadosPedido>;
  return { itens: Array.isArray(d.itens) ? d.itens : [], compradorId: d.compradorId ?? null, recado: d.recado ?? null, original: d.original ?? null };
};

/**
 * Leva um pedido até onde ele pode ir: registra, gera a venda, baixa o repasse ou cancela.
 * Idempotente: rodar de novo com o mesmo pedido não duplica venda, baixa nem tarifa.
 */
export async function processarPedido(canal: CanalMotor, pedido: PedidoNorm, deps: DepsMotor = {}): Promise<Resultado> {
  const r = (await integracao(canal))!;
  return naLoja(r.empresaId, () => processar(canal, pedido, r, deps));
}

async function processar(canal: CanalMotor, pedido: PedidoNorm, r: IntegracaoMarketplace, deps: DepsMotor): Promise<Resultado> {
  const c = info(canal);
  const externoId = pedido.externoId;
  const chave = { canal_externoId: { canal, externoId } };
  const dataPedido = pedido.pagoEm ?? pedido.criadoEm;
  const total = valorItens(pedido);
  const guardado: DadosPedido = { itens: pedido.itens, compradorId: pedido.comprador.id, recado: pedido.recado, original: pedido.dados };
  const base = {
    situacaoExterna: pedido.situacaoExterna, dataPedido, compradorApelido: pedido.comprador.apelido ?? pedido.comprador.id, total: D(total),
    bruto: pedido.totalPago != null ? D(pedido.totalPago) : null, dados: guardado as unknown as Prisma.InputJsonValue,
  };
  const atual = await prisma.pedidoMarketplace.upsert({
    where: chave,
    create: { canal, externoId, etapa: "AGUARDANDO_PAGAMENTO", ...base, compradorNome: pedido.comprador.nome },
    update: base,
  });
  const marcar = (etapa: EtapaPedido, extra: Prisma.PedidoMarketplaceUpdateInput = {}) =>
    prisma.pedidoMarketplace.update({ where: { id: atual.id }, data: { etapa, erro: null, ...extra } }).then(() => etapa);
  const cancelado = pedido.situacao === "CANCELADO";

  if (atual.etapa === "LIBERADO" && !cancelado) return { etapa: "LIBERADO" };
  if (!atual.vendaId && r.importarDesde && pedido.criadoEm < r.importarDesde) return { etapa: await marcar("IGNORADO") };

  if (cancelado) {
    if (atual.etapa === "LIBERADO") {
      await prisma.pedidoMarketplace.update({ where: { id: atual.id }, data: { erro: `Cancelado ${noCanal(c)} depois do repasse: confira o estorno e faça a devolução da venda` } });
      return { etapa: "LIBERADO" };
    }
    if (atual.vendaId && r.cancelarAuto) {
      const cancel = await situacaoCancelada();
      const venda = await prisma.venda.findUnique({ where: { id: atual.vendaId }, select: { situacaoId: true, numero: true } });
      if (cancel && venda && venda.situacaoId !== cancel.id) {
        try {
          await alterarSituacaoPedido(atual.vendaId, cancel.id, usuarioCanal(canal), { observacao: `Pedido ${externoId} cancelado ${noCanal(c)}${pedido.motivoCancelamento ? ` (${pedido.motivoCancelamento})` : ""}` });
        } catch (e) {
          await prisma.pedidoMarketplace.update({ where: { id: atual.id }, data: { etapa: "ERRO", erro: `Cancelado ${noCanal(c)}, mas a venda nº ${venda.numero} não foi cancelada: ${e instanceof Error ? e.message : String(e)}` } });
          return { etapa: "ERRO" };
        }
        return { etapa: await marcar("CANCELADO"), cancelado: true };
      }
    }
    return { etapa: await marcar("CANCELADO", atual.vendaId && !r.cancelarAuto ? { erro: `Cancelado ${noCanal(c)}: cancele a venda no MXERP` } : {}) };
  }
  if (pedido.situacao === "AGUARDANDO_PAGAMENTO") return { etapa: await marcar("AGUARDANDO_PAGAMENTO") };

  const previsao = new Date(dataPedido.getTime() + r.diasLiberacao * 86400_000);
  let vendaCriada = false;
  if (!atual.vendaId) {
    const produtos: string[] = [];
    const faltam: string[] = [];
    for (const i of pedido.itens) {
      const p = await produtoDoItem(canal, i);
      if (p) produtos.push(p); else faltam.push(`${nomeItem(i)}${i.sku ? ` (SKU ${i.sku})` : " (sem SKU)"}`);
    }
    if (faltam.length) return { etapa: await marcar("SEM_VINCULO", { erro: `Ligue ao produto: ${faltam.join("; ")}` }) };
    // pega o pedido antes, para dois processos (agendador e aviso) não gerarem duas vendas
    const pega = await prisma.pedidoMarketplace.updateMany({ where: { id: atual.id, vendaId: null, etapa: { not: "GERANDO" } }, data: { etapa: "GERANDO" } });
    if (!pega.count) return { etapa: "GERANDO" };
    try {
      const clienteId = await clienteDoComprador(canal, pedido);
      const fin = await padroesFinanceiros(r, c);
      const situacao = await situacaoDaVenda(r);
      const cadastro = await prisma.produto.findMany({ where: { id: { in: produtos } }, select: { id: true, nome: true, codigo: true, unidade: true } });
      const porId = new Map(cadastro.map((p) => [p.id, p]));
      const linhas: LinhaProduto[] = pedido.itens.map((i, k) => {
        const p = porId.get(produtos[k])!;
        return {
          produtoId: p.id, nome: p.nome, codigo: p.codigo, unidade: p.unidade, detalhes: `${nomeItem(i)} (${i.anuncioId})`,
          quantidade: String(i.quantidade), tipoValorId: "", valorUnit: i.precoUnit.toFixed(2), desconto: "", descontoPct: false,
        };
      });
      const dia = iso(diaSP(dataPedido));
      const vencimento = iso(diaSP(previsao));
      const quem = pedido.comprador.apelido ?? pedido.comprador.nome;
      const dados: DadosOrcamento = {
        tipo: "PRODUTO", numero: "", clienteId, clienteNome: "", data: dia, validade: "", vendedorId: "", prazoEntrega: "", aosCuidados: "",
        canal: r.canalVenda, centroCusto: "", introducao: "", situacaoId: situacao.id, produtos: linhas, servicos: [],
        transportadoraId: "", transportadoraNome: "", frete: "0", mostrarEntrega: false, enderecoEntregaId: "",
        desconto: "", descontoPct: false, exibirTotal: true, gerarCondicoes: true, condicao: "AVISTA", formaPagamentoId: fin.formaId,
        vencimento, intervaloDias: "30", numParcelas: "1", primeiraParcela: vencimento, parcelas: [],
        observacoes: `Pedido ${c.nome} nº ${externoId}${quem ? ` · comprador ${quem}` : ""}${pedido.recado ? `\nRecado do comprador: ${pedido.recado}` : ""}`,
        observacaoInterna: "", camposExtras: {},
      };
      const v = await salvarPedido(dados, usuarioCanal(canal), undefined, { permitirNegativo: true });
      await prisma.pedidoMarketplace.update({
        where: { id: atual.id },
        data: { vendaId: v.id, etapa: "AGUARDANDO_LIBERACAO", erro: null, compradorNome: pedido.comprador.nome ?? atual.compradorNome, compradorDocumento: so(pedido.comprador.documento) || null, liberacaoPrevista: previsao },
      });
      await historico(canal, v.id, `Venda originada ${noCanal(c)}: pedido nº ${externoId}${quem ? `, comprador ${quem}` : ""}. Itens ${brlTxt(total)}; previsão do repasse ${diaTxt(previsao)}`);
      vendaCriada = true;
    } catch (e) {
      await prisma.pedidoMarketplace.update({ where: { id: atual.id }, data: { etapa: "ERRO", erro: `Venda não gerada: ${e instanceof Error ? e.message : String(e)}` } });
      return { etapa: "ERRO" };
    }
  }
  const p = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { id: atual.id } });
  if (p.vendaId && pedido.marcaHistorico) await historico(canal, p.vendaId, `${c.nome}: pedido ${externoId} ${pedido.marcaHistorico}`);
  const inf = infoRepasse(p.pagamentos);
  if (inf.liberado && inf.repasse != null) {
    const baixa = await baixarRepasse(canal, externoId, inf, r);
    return { etapa: baixa.etapa, vendaCriada, baixado: baixa.baixado };
  }
  const etapa = await marcar("AGUARDANDO_LIBERACAO");
  return { etapa, vendaCriada };
}

/** Repasse visto no extrato: guarda no pedido e, se já há venda, baixa. Repasse de pedido desconhecido fica de lado. */
export async function registrarRepasse(canal: CanalMotor, x: RepasseNorm) {
  const r = (await integracao(canal))!;
  return naLoja(r.empresaId, async () => {
    const p = await prisma.pedidoMarketplace.findUnique({ where: { canal_externoId: { canal, externoId: x.externoId } } });
    if (!p || p.etapa === "LIBERADO") return { etapa: (p?.etapa ?? "IGNORADO") as EtapaPedido, baixado: false };
    const antes = infoRepasse(p.pagamentos);
    // o mesmo pedido pode ter mais de um lançamento no extrato (ajuste, frete): soma tudo
    const mesmo = antes.liberado && antes.liberadoEm === x.liberadoEm.toISOString();
    const inf: InfoRepasse = {
      liberado: true, repasse: arred(x.liquido), liberadoEm: x.liberadoEm.toISOString(),
      detalhe: mesmo ? antes.detalhe : x.detalhe,
    };
    await prisma.pedidoMarketplace.update({ where: { id: p.id }, data: { pagamentos: inf as unknown as Prisma.InputJsonValue, liquido: D(inf.repasse!), liberacaoPrevista: x.liberadoEm } });
    if (!p.vendaId || p.etapa === "IGNORADO" || p.etapa === "CANCELADO") return { etapa: p.etapa as EtapaPedido, baixado: false };
    return baixarRepasse(canal, x.externoId, inf, r);
  });
}

/** Baixa a conta a receber na conta do marketplace e lança a tarifa (diferença para o repasse) como paga. */
async function baixarRepasse(canal: CanalMotor, externoId: string, inf: InfoRepasse, r: IntegracaoMarketplace): Promise<{ etapa: EtapaPedido; baixado: boolean }> {
  const c = info(canal);
  const fin = await padroesFinanceiros(r, c);
  const quando = diaSP(inf.liberadoEm ? new Date(inf.liberadoEm) : new Date());
  const liquido = Number(inf.repasse ?? 0);
  return prisma.$transaction(async (tx) => {
    const [trava] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "PedidoMarketplace" WHERE canal = ${canal} AND "externoId" = ${externoId} FOR UPDATE`;
    const p = await tx.pedidoMarketplace.findUniqueOrThrow({ where: { id: trava.id } });
    if (p.etapa === "LIBERADO" || !p.vendaId) return { etapa: p.etapa as EtapaPedido, baixado: false };
    const contas = await tx.lancamento.findMany({ where: { origemTipo: "VENDA", origemId: p.vendaId, tipo: "RECEBER" }, orderBy: { parcela: "asc" } });
    const venda = await tx.venda.findUniqueOrThrow({ where: { id: p.vendaId }, select: { numero: true, empresaId: true } });
    if (!contas.length) {
      await tx.pedidoMarketplace.update({ where: { id: p.id }, data: { etapa: "ERRO", erro: `Repasse liberado, mas a venda nº ${venda.numero} não tem conta a receber (a situação dela não lança o financeiro?)` } });
      return { etapa: "ERRO" as EtapaPedido, baixado: false };
    }
    const pendentes = contas.filter((l) => !l.pagoEm);
    const recebido = contas.reduce((s, l) => s + Number(l.valor), 0);
    const tarifa = arred(recebido - liquido);
    if (pendentes.length < contas.length) {
      await tx.pedidoMarketplace.update({ where: { id: p.id }, data: { etapa: "LIBERADO", liberadoEm: quando, tarifa: D(Math.max(0, tarifa)), erro: "A conta a receber já tinha sido baixada à mão: a tarifa não foi lançada" } });
      return { etapa: "LIBERADO" as EtapaPedido, baixado: false };
    }
    // repasse maior que o valor dos itens (frete pago pelo comprador, incentivo): a sobra entra como acréscimo
    const sobra = tarifa < 0 ? -tarifa : 0;
    for (const [k, l] of pendentes.entries()) {
      const juros = k === 0 ? sobra : 0;
      await tx.lancamento.update({ where: { id: l.id }, data: { pagoEm: quando, contaBancariaId: fin.contaId, juros: D(juros), desconto: D(0), valorPago: D(Number(l.valor) + juros), observacao: [l.observacao, `Repasse ${doCanal(c)} (pedido ${externoId})`].filter(Boolean).join("\n") } });
    }
    let lancamentoTarifaId: string | null = null;
    if (tarifa > 0.009) {
      const partes = (inf.detalhe ?? []).filter((x) => Math.abs(x.valor) > 0.009).map((x) => `${x.rotulo} ${brlTxt(Math.abs(x.valor))}`);
      const t = await tx.lancamento.create({
        data: {
          tipo: "PAGAR", descricao: `Tarifas ${c.nome} · pedido ${externoId} (venda nº ${venda.numero})`, categoriaId: fin.tarifaId, contaBancariaId: fin.contaId,
          formaPagamentoId: fin.formaId, valor: D(tarifa), vencimento: quando, competencia: quando, pagoEm: quando, valorPago: D(tarifa), empresaId: venda.empresaId,
          observacao: `Descontado no repasse ${doCanal(c)}${partes.length ? `: ${partes.join(", ")}` : " (comissão, taxas, frete e afiliados)"}`,
        },
      });
      lancamentoTarifaId = t.id;
    }
    await tx.pedidoMarketplace.update({ where: { id: p.id }, data: { etapa: "LIBERADO", liberadoEm: quando, liquido: D(liquido), tarifa: D(Math.max(0, tarifa)), lancamentoTarifaId, erro: null } });
    await tx.vendaHistorico.create({ data: { vendaId: p.vendaId, usuarioNome: c.nome, descricao: `${c.nome} repassou o pedido ${externoId}: recebido ${brlTxt(liquido)} na conta, tarifas ${brlTxt(Math.max(0, tarifa))}` } });
    return { etapa: "LIBERADO" as EtapaPedido, baixado: true };
  });
}

// ---------- sincronização

export type ResumoSinc = { pedidos: number; vendas: number; baixas: number; cancelados: number; semVinculo: number; erros: string[] };

export const textoResumo = (r: ResumoSinc) =>
  `${r.pedidos} pedido(s) conferido(s): ${r.vendas} venda(s) nova(s), ${r.baixas} repasse(s) baixado(s), ${r.cancelados} cancelado(s)${r.semVinculo ? `, ${r.semVinculo} esperando ligar o produto` : ""}${r.erros.length ? `, ${r.erros.length} erro(s): ${r.erros[0]}` : ""}`;

/**
 * Busca os pedidos alterados desde a última vez (com 2 dias de folga), o extrato de repasses e reconfere os pedidos
 * com erro ou sem vínculo. Sem conexão, desligada ou com a busca automática desligada (quando `auto`), não faz nada.
 */
export async function sincronizar(canal: CanalMotor, deps: DepsMotor & { auto?: boolean } = {}): Promise<ResumoSinc | { ignorado: string }> {
  const c = info(canal);
  const r = await integracao(canal);
  if (!r?.refreshTokenCifrado) return { ignorado: `${c.nome} não conectado` };
  if (!r.ativo) return { ignorado: `integração com ${oCanal(c).toLowerCase()} desligada` };
  if (deps.auto && !r.sincronizarAuto) return { ignorado: "busca automática desligada" };
  const ad = adaptador(canal);
  const agora = deps.agora ?? new Date();
  const res: ResumoSinc = { pedidos: 0, vendas: 0, baixas: 0, cancelados: 0, semVinculo: 0, erros: [] };
  const conta = (x: Resultado) => {
    res.pedidos++;
    if (x.vendaCriada) res.vendas++;
    if (x.baixado) res.baixas++;
    if (x.cancelado) res.cancelados++;
    if (x.etapa === "SEM_VINCULO") res.semVinculo++;
  };
  try {
    const cx = await conexao(canal, deps);
    // no máximo 90 dias para trás numa busca (a primeira, com "pedidos a partir de" antigo)
    const inicio = new Date(Math.max(r.importarDesde?.getTime() ?? agora.getTime() - 30 * 86400_000, (r.ultimaSincEm?.getTime() ?? 0) - 2 * 86400_000, agora.getTime() - 90 * 86400_000));
    const alterados = await ad.pedidosAlterados(cx, inicio, agora);
    const parados = await naLoja(r.empresaId, () => prisma.pedidoMarketplace.findMany({
      where: { canal, etapa: { in: ["ERRO", "SEM_VINCULO", "GERANDO"] }, updatedAt: { lte: new Date(agora.getTime() - 10 * 60_000) } }, take: 100, select: { id: true, externoId: true, etapa: true, vendaId: true },
    }));
    for (const p of parados) if (p.etapa === "GERANDO" && !p.vendaId) await prisma.pedidoMarketplace.update({ where: { id: p.id }, data: { etapa: "ERRO" } });
    const vistos = new Set(alterados.map((p) => p.externoId));
    const faltam = parados.map((p) => p.externoId).filter((x) => !vistos.has(x));
    const todos = [...alterados, ...(faltam.length ? await ad.pedidos(cx, faltam) : [])];
    for (const pedido of todos) {
      try { conta(await processarPedido(canal, pedido, { ...deps, agora })); } catch (e) { res.erros.push(`Pedido ${pedido.externoId}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    if (ad.repasses) {
      const maisAntigo = await naLoja(r.empresaId, () => prisma.pedidoMarketplace.findFirst({ where: { canal, etapa: "AGUARDANDO_LIBERACAO" }, orderBy: { dataPedido: "asc" }, select: { dataPedido: true } }));
      const deRep = new Date(Math.max(agora.getTime() - 90 * 86400_000, Math.min(inicio.getTime(), maisAntigo?.dataPedido.getTime() ?? inicio.getTime())));
      for (const x of await ad.repasses(cx, deRep, agora)) {
        try {
          const b = await registrarRepasse(canal, x);
          if (b.baixado) res.baixas++;
        } catch (e) { res.erros.push(`Repasse ${x.externoId}: ${e instanceof Error ? e.message : String(e)}`); }
      }
    }
    await prisma.integracaoMarketplace.update({ where: { id: canal }, data: { ultimaSincEm: agora, ultimaSincMsg: textoResumo(res) } });
    return res;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await prisma.integracaoMarketplace.update({ where: { id: canal }, data: { ultimaSincMsg: `Erro: ${msg}` } });
    throw e;
  }
}

/** Aviso (webhook): o endereço leva um token secreto e o adaptador confere a assinatura do marketplace. */
export async function receberNotificacao(canal: CanalMotor, token: string, cabecalhos: Headers, corpo: string, deps: DepsMotor = {}) {
  const r = await integracao(canal);
  if (!r?.webhookToken || Buffer.from(token).length !== Buffer.from(r.webhookToken).length || !timingSafeEqual(Buffer.from(token), Buffer.from(r.webhookToken))) return { status: 404 as const };
  if (!r.ativo || !r.refreshTokenCifrado) return { status: 200 as const, ignorado: "integração desligada" };
  const aviso = adaptador(canal).notificacao(r, cabecalhos, corpo);
  if (!aviso) return { status: 401 as const };
  if (aviso.outraLoja) return { status: 200 as const, ignorado: "outra loja" };
  if (aviso.pedido) {
    const cx = await conexao(canal, deps);
    const [pedido] = await adaptador(canal).pedidos(cx, [aviso.pedido]);
    if (!pedido) return { status: 200 as const, ignorado: "pedido não encontrado" };
    const x = await processarPedido(canal, pedido, deps);
    return { status: 200 as const, etapa: x.etapa };
  }
  if (aviso.atendimento) {
    const { sincronizarAtendimento } = await import("./atendimento");
    await sincronizarAtendimento(canal, deps);
    return { status: 200 as const, atendimento: true };
  }
  return { status: 200 as const, ignorado: aviso.tipo ?? "aviso sem uso" };
}

/** Liga um anúncio a um produto (pelo código) e reprocessa os pedidos que esperavam por ele. */
export async function vincularAnuncio(anuncioIdInterno: string, codigoProduto: string, deps: DepsMotor = {}) {
  const a = await prisma.anuncioMarketplace.findUniqueOrThrow({ where: { id: anuncioIdInterno } });
  if (!(a.canal in CANAIS)) throw new MarketplaceError("Este anúncio não é deste marketplace");
  const canal = a.canal as CanalMotor;
  const codigo = codigoProduto.trim();
  let produtoId: string | null = null;
  if (codigo) {
    const p = (await prisma.produto.findUnique({ where: { codigo }, select: { id: true } })) ?? (await prisma.produto.findFirst({ where: { gtin: codigo }, select: { id: true } }));
    if (!p) throw new MarketplaceError(`Não há produto com o código ${codigo}`);
    produtoId = p.id;
  }
  await prisma.anuncioMarketplace.update({ where: { id: a.id }, data: { produtoId } });
  if (!produtoId) return { reprocessados: 0 };
  const r = await integracao(canal);
  const esperando = await naLoja(r?.empresaId ?? null, () => prisma.pedidoMarketplace.findMany({ where: { canal, etapa: "SEM_VINCULO" } }));
  const doAnuncio = esperando.filter((p) => dadosPedido(p.dados).itens.some((i) => i.anuncioId === a.anuncioId && i.variacaoId === a.variacaoId));
  if (!doAnuncio.length) return { reprocessados: 0 };
  const cx = await conexao(canal, deps);
  let n = 0;
  for (const pedido of await adaptador(canal).pedidos(cx, doAnuncio.map((p) => p.externoId))) { await processarPedido(canal, pedido, deps); n++; }
  return { reprocessados: n };
}

/** Pedido com erro: consulta de novo e processa. */
export async function reprocessarPedido(id: string, deps: DepsMotor = {}) {
  const p = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { id } });
  if (!(p.canal in CANAIS)) throw new MarketplaceError("Este pedido não é deste marketplace");
  const canal = p.canal as CanalMotor;
  if (p.etapa === "GERANDO" && !p.vendaId) await prisma.pedidoMarketplace.update({ where: { id: p.id }, data: { etapa: "ERRO" } });
  const cx = await conexao(canal, deps);
  const [pedido] = await adaptador(canal).pedidos(cx, [p.externoId]);
  if (!pedido) throw new MarketplaceError(`${oCanal(info(canal))} não encontrou o pedido ${p.externoId}`);
  return processarPedido(canal, pedido, deps);
}

/** Canais do motor conectados (para o agendador e a lista de pedidos). */
export async function canaisConectados() {
  const l = await prisma.integracaoMarketplace.findMany({ where: { id: { in: LISTA_CANAIS.map((c) => c.canal) }, refreshTokenCifrado: { not: null } }, select: { id: true } });
  return l.map((x) => x.id as CanalMotor);
}
