import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { aoAvisoDosIrmaos, avisarIrmaos } from "@/lib/processos/irmaos";

/**
 * Multiempresa ("lojas", como no Gestão Click): cada CNPJ é uma Empresa.
 *
 *  - Compartilhado entre as lojas: clientes, fornecedores, produtos, serviços e usuários (cada usuário entra nas
 *    lojas de Usuario.lojas, vazio = todas, e pode ter outro papel numa delas em Usuario.papelPorLoja).
 *  - Separado por loja (coluna empresaId): vendas, OS, orçamentos, compras, financeiro, caixa do PDV, notas fiscais,
 *    contratos, chamados, estoque (depósitos) e os documentos de estoque.
 *
 * A loja atual fica no cookie mxerp_loja (trocada no cartão da empresa, no topo do menu). A extensão do Prisma abaixo
 * grava a loja atual em todo registro novo desses modelos e filtra as listagens por ela. Registros antigos sem loja
 * (empresaId nulo) aparecem em todas. Consultas por um registro específico (id, origemId, número, chave…) não são
 * filtradas, para que um link para a venda de outra loja continue abrindo.
 */
export const COOKIE_LOJA = "mxerp_loja";

export const MODELOS_POR_LOJA = new Set([
  "Venda", "OrdemServico", "Orcamento", "Compra", "Lancamento", "CaixaPdv", "NotaFiscal", "NotaRecebida",
  "InutilizacaoNumeracao", "Contrato", "Deposito", "AjusteEstoque", "Inventario", "Devolucao", "Cotacao", "Chamado",
  "TransferenciaEstoque", "MensagemWhatsapp", "PedidoMarketplace", "CarteiraFechamento",
  // loja de veículos
  "Financeira", "Vistoria", "Negociacao",
]);

/**
 * Documentos numerados por empresa (cada empresa tem a sua sequência: a venda nº 7285 pode existir na MXTECH e na
 * VFX). Neles o número não aponta para um registro único, então a busca por número continua filtrada pela loja.
 */
export const MODELOS_NUMERADOS = new Set([
  "Venda", "OrdemServico", "Orcamento", "Compra", "Devolucao", "AjusteEstoque", "TransferenciaEstoque", "Inventario",
  "Cotacao", "Contrato", "Chamado", "Vistoria", "Negociacao",
]);

/** Campos que apontam para um registro específico: com eles a consulta não é filtrada pela loja. */
const REFERENCIAS = new Set([
  "id", "origemId", "chave", "numero", "token", "osId", "vendaId", "compraId", "contratoId", "lancamentoId", "notaId",
  "caixaId", "contaBancariaId", "depositoId", "localId", "transacaoId", "transferenciaId", "devolucaoId", "orcamentoId",
  "cotacaoId", "chamadoId", "inventarioId", "ajusteId", "boletoId", "empresaId", "idLegado", "chaveNfe",
  // cadastros do grupo (Pessoa, Produto, Serviço): achar pelo documento ou código mesmo se for só de outra empresa
  "documento", "codigo", "codigoCliente", "codigoFornecedor", "codigoTransportadora", "codigoBarras",
]);

/**
 * Estrutura separada por empresa (coluna empresaId, "" = a principal, a primeira cadastrada): cada CNPJ tem o seu
 * plano de contas, centros de custo, formas de pagamento, contas bancárias, regras da conciliação, modelos de
 * mensagem, situações, canais e campos extras. A empresa nova nasce com uma cópia da principal (estrutura.ts).
 * Para achar pelo nome, use `{ empresaId_nome: { empresaId: LOJA_ATUAL, nome } }`: a extensão troca pela empresa atual.
 */
export const MODELOS_ESTRUTURA = new Set([
  "CategoriaFinanceira", "CentroCusto", "FormaPagamento", "ContaBancaria", "RegraConciliacao", "ModeloMensagem",
  "SituacaoOsConfig", "SituacaoVendaConfig", "SituacaoCompraConfig", "SituacaoOrcamento", "CanalVenda", "CampoExtra",
]);
/** Guardados por chave: a da principal com a chave pura; a das outras empresas, "chave#emp:<id>". */
const MODELOS_CHAVE = new Set(["Configuracao", "FavorecidoExtrato"]);
/** Cadastros do grupo: aparecem nas empresas marcadas no cadastro (lojas; vazio = todas). */
export const MODELOS_GRUPO = new Set(["Pessoa", "Produto", "Servico"]);
/** Marcador trocado pela empresa da estrutura atual ("" na principal). */
export const LOJA_ATUAL = "\u0000empresa-atual";
const SUFIXO = "#emp:";

type Ctx = { loja?: string | null; todas?: boolean; estrutura?: string | null };
const contexto = new AsyncLocalStorage<Ctx>();

/** Roda com uma loja definida (agendador, scripts, processamento de contratos). */
export const naLoja = <T>(lojaId: string | null, fn: () => Promise<T>) => contexto.run({ loja: lojaId }, async () => await fn());
/** Roda sem filtro de loja (relatórios consolidados, conciliação bancária, migração). */
export const todasAsLojas = async <T>(fn: () => Promise<T>) => {
  // a estrutura (plano de contas, contas bancárias…) continua a da empresa de quem está usando
  const { prisma } = await import("@/lib/db");
  const estrutura = await lojaReal(prisma as unknown as PrismaClient);
  return contexto.run({ todas: true, estrutura }, async () => await fn());
};

type EmpresaResumo = { id: string; ativa: boolean; vendeProdutos?: boolean };
let cacheEmpresas: { lista: EmpresaResumo[]; ate: number } | null = null;
const cacheUsuario = new Map<string, { lojas: string[]; ate: number }>();

function esquecerLojas() {
  cacheEmpresas = null;
  cacheUsuario.clear();
}
/** Esquece o cache (depois de cadastrar/alterar empresa ou usuário), neste processo e nos outros do mesmo cliente. */
export function limparCacheLojas() {
  esquecerLojas();
  avisarIrmaos("lojas");
}
aoAvisoDosIrmaos("lojas", esquecerLojas);

async function empresas(base: PrismaClient): Promise<EmpresaResumo[]> {
  if (cacheEmpresas && cacheEmpresas.ate > Date.now()) return cacheEmpresas.lista;
  const lista = await base.empresa.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, ativa: true, vendeProdutos: true } });
  cacheEmpresas = { lista, ate: Date.now() + 30_000 };
  return lista;
}

/** Lojas que o usuário pode usar (vazio no cadastro = todas as ativas). */
export function lojasPermitidas(todas: EmpresaResumo[], doUsuario: string[]) {
  const ativas = todas.filter((e) => e.ativa);
  const lista = doUsuario.length ? ativas.filter((e) => doUsuario.includes(e.id)) : ativas;
  return lista.length ? lista : ativas;
}

/** Escolhe a loja: a do cookie, se o usuário tem acesso; senão a primeira permitida. */
export function escolherLoja(permitidas: { id: string }[], doCookie: string | null | undefined) {
  if (doCookie && permitidas.some((e) => e.id === doCookie)) return doCookie;
  return permitidas[0]?.id ?? null;
}

/**
 * Loja da requisição atual. null = sem filtro (nenhuma empresa cadastrada, agendador, scripts, ou todasAsLojas).
 * Usa o cliente sem extensão (base) para não entrar em laço.
 */
export async function lojaDoContexto(base: PrismaClient): Promise<string | null> {
  if (contexto.getStore()?.todas) return null;
  return lojaReal(base);
}

/** Loja de quem está usando, mesmo dentro de todasAsLojas. */
async function lojaReal(base: PrismaClient): Promise<string | null> {
  const ctx = contexto.getStore();
  if (ctx?.todas) return ctx.estrutura ?? null;
  if (ctx && "loja" in ctx) return ctx.loja ?? null;
  let sessao: string | undefined, cookieLoja: string | undefined;
  try {
    const { cookies } = await import("next/headers");
    const c = await cookies();
    sessao = c.get("mxerp_sessao")?.value;
    cookieLoja = c.get(COOKIE_LOJA)?.value;
  } catch {
    return null; // fora de uma requisição web
  }
  if (!sessao) return null; // agendador e rotas públicas: sem loja
  const todas = await empresas(base);
  if (!todas.length) return null;
  return escolherLoja(lojasPermitidas(todas, await lojasDaSessao(base, sessao)), cookieLoja);
}

/** Usuario.lojas de quem está logado (guardado por 30 s). */
async function lojasDaSessao(base: PrismaClient, sessao: string): Promise<string[]> {
  const chave = createHash("sha256").update(sessao).digest("hex");
  let u = cacheUsuario.get(chave);
  if (!u || u.ate < Date.now()) {
    const s = await base.sessao.findUnique({ where: { tokenHash: chave }, select: { usuario: { select: { lojas: true } } } });
    u = { lojas: s?.usuario.lojas ?? [], ate: Date.now() + 30_000 };
    cacheUsuario.set(chave, u);
  }
  return u.lojas;
}

/**
 * Usuário limitado a parte das empresas (Usuários › Empresas): ids das empresas em que ele entra. null = sem limite
 * (entra em todas as ativas, agendador, scripts, naLoja/todasAsLojas, nenhuma empresa cadastrada).
 */
export function empresasRestritas(todas: EmpresaResumo[], doUsuario: string[]): string[] | null {
  if (!doUsuario.length) return null;
  const ativas = todas.filter((e) => e.ativa);
  const lista = lojasPermitidas(todas, doUsuario);
  return lista.length < ativas.length ? lista.map((e) => e.id) : null;
}

async function restricaoDaRequisicao(base: PrismaClient): Promise<string[] | null> {
  if (contexto.getStore()) return null; // naLoja / todasAsLojas: rotina interna
  let sessao: string | undefined;
  try {
    const { cookies } = await import("next/headers");
    sessao = (await cookies()).get("mxerp_sessao")?.value;
  } catch {
    return null;
  }
  if (!sessao) return null;
  const todas = await empresas(base);
  if (!todas.length) return null;
  return empresasRestritas(todas, await lojasDaSessao(base, sessao));
}

/** Empresa efetiva de um usuário (a do cookie, se ele tem acesso; senão a primeira permitida). */
export async function lojaEfetivaDoUsuario(lojasDoUsuario: string[], cookieLoja: string | null | undefined): Promise<string | null> {
  const { prisma } = await import("@/lib/db");
  const todas = await empresas(prisma as unknown as PrismaClient);
  return escolherLoja(lojasPermitidas(todas, lojasDoUsuario), cookieLoja);
}

/**
 * Documentos que um usuário limitado a algumas empresas não abre nem por link (id, número, chave…) quando são de
 * outra empresa. Ficam de fora as contas (Lancamento) e as notas: a OS da MXTECH com serviços faturados pela VFX
 * precisa enxergar as parcelas e a NFS-e da VFX para não lançar nem emitir de novo.
 */
export const DOCUMENTOS_RESTRITOS = new Set([
  "Venda", "OrdemServico", "Orcamento", "Compra", "CaixaPdv", "Contrato", "Devolucao", "Cotacao", "Chamado",
  "AjusteEstoque", "Inventario", "PedidoMarketplace", "CarteiraFechamento", "Financeira", "Vistoria", "Negociacao",
]);

/** where + "empresa entre as permitidas (ou sem empresa)", mantendo os campos únicos no topo (findUnique). */
export function filtrarPorEmpresas(where: unknown, ids: string[]) {
  const f = { OR: [{ empresaId: { in: ids } }, { empresaId: null }] };
  if (!where || typeof where !== "object" || !Object.keys(where).length) return f;
  const w = where as Record<string, unknown>;
  const and = w.AND === undefined ? [] : Array.isArray(w.AND) ? w.AND : [w.AND];
  return { ...w, AND: [...and, f] };
}

const LEITURAS = new Set(["findMany", "findFirst", "findFirstOrThrow", "count", "aggregate", "groupBy"]);
/** Leituras de um registro pelo campo único (nunca filtradas pela loja: só pela restrição do usuário). */
const UNICOS = new Set(["findUnique", "findUniqueOrThrow"]);

/**
 * true quando o where aponta para um registro específico (não é uma listagem).
 * Com `idsSaoLista`, só valor exato conta como referência: `id: { in: [...] }` (ex.: OS com peça em falta, achadas
 * pelas reservas) ou `localId: { not: null }` são listagens e continuam filtradas pela loja; senão a lista mostrava
 * os documentos de todas as empresas.
 */
export function consultaPorReferencia(where: unknown, idsSaoLista = false, numeroNaoReferencia = false): boolean {
  if (!where || typeof where !== "object") return false;
  const w = where as Record<string, unknown>;
  const ref = (x: unknown) => consultaPorReferencia(x, idsSaoLista, numeroNaoReferencia);
  for (const [k, v] of Object.entries(w)) {
    if (numeroNaoReferencia && k === "numero") continue;
    // filtro (lista de ids, "não nulo", maior que…) não aponta para um registro: só valor exato ou { equals }
    if (idsSaoLista && REFERENCIAS.has(k) && v && typeof v === "object" && !("equals" in v)) continue;
    if (REFERENCIAS.has(k) && v !== undefined && v !== null) return true; // "campo: null" é filtro, não referência
    if (k === "AND") {
      const lista = Array.isArray(v) ? v : [v];
      if (lista.some(ref)) return true;
    }
    // OR em que todas as opções apontam para um registro (ex.: idLegado ou número)
    if (k === "OR" && Array.isArray(v) && v.length && v.every(ref)) return true;
  }
  return false;
}

/** Acrescenta o filtro da loja (registros da loja ou sem loja). */
export function filtrarPorLoja(where: unknown, loja: string) {
  const f = { OR: [{ empresaId: loja }, { empresaId: null }] };
  return where && Object.keys(where as object).length ? { AND: [where, f] } : f;
}

const comLoja = (data: unknown, loja: string) => {
  if (!data || typeof data !== "object") return data;
  const d = data as Record<string, unknown>;
  return d.empresaId === undefined ? { ...d, empresaId: loja } : d;
};

/** Empresa da estrutura atual: "" para a principal (ou sem empresa no contexto), senão o id. */
export async function empresaDaEstrutura(base: PrismaClient): Promise<string> {
  const loja = await lojaReal(base);
  if (!loja) return "";
  return (await empresas(base))[0]?.id === loja ? "" : loja;
}

/** Id da empresa principal (a primeira cadastrada); null sem empresa cadastrada. */
export async function empresaPrincipalId(): Promise<string | null> {
  const { prisma } = await import("@/lib/db");
  return (await empresas(prisma as unknown as PrismaClient))[0]?.id ?? null;
}

/** Troca o marcador LOJA_ATUAL pela empresa (em where/data, em qualquer nível). */
function trocarMarcador(v: unknown, emp: string): unknown {
  if (v === LOJA_ATUAL) return emp;
  if (Array.isArray(v)) return v.map((x) => trocarMarcador(x, emp));
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, trocarMarcador(x, emp)]));
  }
  return v;
}
const temMarcador = (v: unknown): boolean =>
  v === LOJA_ATUAL || (Array.isArray(v) ? v.some(temMarcador) : !!v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype && Object.values(v).some(temMarcador));

const comEmpresa = (data: unknown, emp: string) => {
  if (!data || typeof data !== "object") return data;
  const d = data as Record<string, unknown>;
  return d.empresaId === undefined ? { ...d, empresaId: emp } : d;
};
const GRAVA_LISTA = new Set(["updateMany", "deleteMany", "updateManyAndReturn"]);

async function estrutura(base: PrismaClient, operation: string, a: Record<string, unknown>, query: (a: unknown) => Promise<unknown>) {
  const emp = await empresaDaEstrutura(base);
  let x = temMarcador(a) ? (trocarMarcador(a, emp) as Record<string, unknown>) : a;
  if (operation === "create") x = { ...x, data: comEmpresa(x.data, emp) };
  else if (operation === "createMany" || operation === "createManyAndReturn") x = { ...x, data: Array.isArray(x.data) ? x.data.map((d) => comEmpresa(d, emp)) : comEmpresa(x.data, emp) };
  else if (operation === "upsert") x = { ...x, create: comEmpresa(x.create, emp) };
  else if ((LEITURAS.has(operation) || GRAVA_LISTA.has(operation)) && !consultaPorReferencia(x.where)) {
    const f = { empresaId: emp };
    x = { ...x, where: x.where && Object.keys(x.where as object).length ? { AND: [x.where, f] } : f };
  }
  return query(x);
}

/** Configuração/favorecido: a chave ganha o sufixo da empresa (menos na principal), e o resultado volta sem ele. */
async function porChave(base: PrismaClient, operation: string, a: Record<string, unknown>, query: (a: unknown) => Promise<unknown>) {
  const emp = await empresaDaEstrutura(base);
  if (!emp) {
    if (LEITURAS.has(operation) || GRAVA_LISTA.has(operation)) {
      const f = { NOT: { chave: { contains: SUFIXO } } };
      return query({ ...a, where: a.where && Object.keys(a.where as object).length ? { AND: [a.where, f] } : f });
    }
    return query(a);
  }
  const suf = `${SUFIXO}${emp}`;
  const comSufixo = (w: unknown) => {
    if (!w || typeof w !== "object") return w;
    const o = w as Record<string, unknown>;
    if (typeof o.chave === "string") return { ...o, chave: o.chave + suf };
    if (o.chave && typeof o.chave === "object") {
      const c = o.chave as Record<string, unknown>;
      return { ...o, chave: { ...c, ...(Array.isArray(c.in) ? { in: c.in.map((k) => `${k}${suf}`) } : {}), ...(typeof c.equals === "string" ? { equals: c.equals + suf } : {}) } };
    }
    return o;
  };
  const tirar = (r: unknown): unknown => {
    if (Array.isArray(r)) return r.map(tirar);
    if (r && typeof r === "object" && typeof (r as { chave?: unknown }).chave === "string") {
      const o = r as { chave: string };
      return o.chave.endsWith(suf) ? { ...o, chave: o.chave.slice(0, -suf.length) } : o;
    }
    return r;
  };
  const x: Record<string, unknown> = { ...a };
  if (x.where) x.where = comSufixo(x.where);
  if (operation === "create") x.data = comSufixo(x.data);
  if (operation === "createMany" || operation === "createManyAndReturn") x.data = Array.isArray(x.data) ? x.data.map(comSufixo) : comSufixo(x.data);
  if (operation === "upsert") x.create = comSufixo(x.create);
  if ((LEITURAS.has(operation) || GRAVA_LISTA.has(operation)) && !(x.where && typeof (x.where as { chave?: unknown }).chave === "string")) {
    const f = { chave: { endsWith: suf } };
    x.where = x.where && Object.keys(x.where as object).length ? { AND: [x.where, f] } : f;
  }
  return tirar(await query(x));
}

/** A empresa vende produtos? (empresa só de serviços: não) */
export async function lojaVendeProdutos(base: PrismaClient, loja: string) {
  return (await empresas(base)).find((e) => e.id === loja)?.vendeProdutos !== false;
}

/**
 * Clientes, produtos e serviços: do grupo, e aparecem só nas empresas marcadas em "lojas" (vazio = em todas).
 * Na empresa que não vende produtos (só de serviços), nenhum produto aparece.
 */
async function doGrupo(base: PrismaClient, model: string, operation: string, a: Record<string, unknown>, query: (a: unknown) => Promise<unknown>) {
  if (!LEITURAS.has(operation)) return query(a);
  const loja = await lojaDoContexto(base);
  if (!loja) return query(a);
  const semProdutos = model === "Produto" && !(await lojaVendeProdutos(base, loja));
  // sem produtos: só a busca por um registro exato passa (código/id igual), não "código contém…"
  if (consultaPorReferencia(a.where, semProdutos)) return query(a);
  const f = semProdutos
    ? { id: { in: [] as string[] } }
    : { OR: [{ lojas: { has: loja } }, { lojas: { isEmpty: true } }] };
  return query({ ...a, where: a.where && Object.keys(a.where as object).length ? { AND: [a.where, f] } : f });
}

/**
 * Registros sem empresa própria, que pertencem à empresa do documento ou da conta a que apontam: nas listagens,
 * só aparecem os da empresa atual (extrato da conta bancária da empresa, boletos e avisos das contas dela,
 * vale-compra da devolução dela, saldo e movimento do estoque nos depósitos dela, movimento do caixa dela).
 */
type FiltroDerivado = (loja: string, estrutura: string) => Record<string, unknown>;
const daLoja = (loja: string) => ({ OR: [{ empresaId: loja }, { empresaId: null }] });
export const MODELOS_DERIVADOS: Record<string, FiltroDerivado> = {
  TransacaoBancaria: (_l, emp) => ({ contaBancaria: { empresaId: emp } }),
  Boleto: (l) => ({ OR: [{ lancamento: daLoja(l) }, { lancamentoId: null }] }),
  // o aviso é da empresa da conta do Inter onde o boleto foi pago (os antigos sem empresa: pela conta envolvida)
  AvisoBoleto: (l) => ({ OR: [{ empresaId: l }, { empresaId: null, OR: [{ lancamento: daLoja(l) }, { lancamentoId: null }] }] }),
  ValeCompra: (l) => ({ OR: [{ devolucao: daLoja(l) }, { devolucaoId: null }] }),
  Saldo: (l) => ({ local: { deposito: daLoja(l) } }),
  MovimentoEstoque: (l) => ({ local: { deposito: daLoja(l) } }),
  Reserva: (l) => ({ OR: [{ local: { deposito: daLoja(l) } }, { localId: null }] }),
  MovimentoCaixa: (l) => ({ caixa: daLoja(l) }),
};

async function derivado(base: PrismaClient, model: string, operation: string, a: Record<string, unknown>, query: (a: unknown) => Promise<unknown>) {
  if (!LEITURAS.has(operation) || consultaPorReferencia(a.where, true)) return query(a);
  const loja = await lojaDoContexto(base);
  if (!loja) return query(a);
  const f = MODELOS_DERIVADOS[model](loja, await empresaDaEstrutura(base));
  return query({ ...a, where: a.where && Object.keys(a.where as object).length ? { AND: [a.where, f] } : f });
}

/** Linhas de produto de venda, OS e orçamento: na empresa que não vende produtos, só item avulso. */
const MODELOS_ITEM_PRODUTO = new Set(["VendaItem", "OsItemProduto", "OrcamentoItem"]);
export const MSG_SEM_PRODUTOS = "é só de serviços e não vende produtos. Troque para a empresa certa no topo do menu.";

/** Recusa produto de outra empresa na empresa só de serviços (só nas telas; scripts e migração com loja definida passam). */
export async function conferirProdutos(base: PrismaClient, data: unknown) {
  if (contexto.getStore()) return;
  const linhas = (Array.isArray(data) ? data : [data]) as { produtoId?: unknown }[];
  const ids = [...new Set(linhas.map((l) => l?.produtoId).filter((x): x is string => typeof x === "string"))];
  if (!ids.length) return;
  const loja = await lojaDoContexto(base);
  if (!loja || (await lojaVendeProdutos(base, loja))) return;
  const ruins = await base.produto.findMany({
    where: { id: { in: ids }, codigo: { not: "ITEM-AVULSO" } },
    select: { nome: true }, take: 3,
  });
  if (ruins.length) {
    const emp = await base.empresa.findUnique({ where: { id: loja }, select: { nomeFantasia: true, razaoSocial: true } });
    throw new Error(`${emp?.nomeFantasia || emp?.razaoSocial || "Esta empresa"} ${MSG_SEM_PRODUTOS} (${ruins.map((r) => r.nome).join(", ")})`);
  }
}

/** Extensão do Prisma: grava a loja nos registros novos e filtra as listagens. `base` = cliente sem extensões. */
export function extensaoLoja(base: PrismaClient) {
  return {
    name: "loja",
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }: { model?: string; operation: string; args: unknown; query: (a: unknown) => Promise<unknown> }) {
          if (!model) return query(args);
          if (MODELOS_ESTRUTURA.has(model)) return estrutura(base, operation, (args ?? {}) as Record<string, unknown>, query);
          if (MODELOS_CHAVE.has(model)) return porChave(base, operation, (args ?? {}) as Record<string, unknown>, query);
          if (MODELOS_GRUPO.has(model)) return doGrupo(base, model, operation, (args ?? {}) as Record<string, unknown>, query);
          if (MODELOS_ITEM_PRODUTO.has(model) && (operation === "create" || operation === "createMany")) await conferirProdutos(base, (args as { data?: unknown }).data);
          if (model in MODELOS_DERIVADOS) return derivado(base, model, operation, (args ?? {}) as Record<string, unknown>, query);
          if (!MODELOS_POR_LOJA.has(model)) return query(args);
          const a = (args ?? {}) as Record<string, unknown>;
          const porReferencia = UNICOS.has(operation) || (LEITURAS.has(operation) && consultaPorReferencia(a.where, true, MODELOS_NUMERADOS.has(model)));
          if (porReferencia && DOCUMENTOS_RESTRITOS.has(model)) {
            // usuário limitado a algumas empresas: o link para o documento de outra empresa não abre
            const ids = await restricaoDaRequisicao(base);
            if (ids) return query({ ...a, where: filtrarPorEmpresas(a.where, ids) });
          }
          if (operation === "create" || operation === "createMany" || operation === "upsert" || LEITURAS.has(operation)) {
            if (porReferencia) return query(args);
            const loja = await lojaDoContexto(base);
            if (!loja) return query(args);
            if (operation === "create") return query({ ...a, data: comLoja(a.data, loja) });
            if (operation === "createMany") return query({ ...a, data: Array.isArray(a.data) ? a.data.map((d) => comLoja(d, loja)) : comLoja(a.data, loja) });
            if (operation === "upsert") return query({ ...a, create: comLoja(a.create, loja) });
            return query({ ...a, where: filtrarPorLoja(a.where, loja) });
          }
          return query(args);
        },
      },
    },
  };
}

/** conferirProdutos com o cliente da aplicação (para gravações aninhadas, como os produtos do orçamento). */
export async function conferirProdutosDaLoja(linhas: { produtoId?: string | null }[]) {
  const { prisma } = await import("@/lib/db");
  return conferirProdutos(prisma as unknown as PrismaClient, linhas);
}

/** Loja atual usando o cliente da aplicação (para consultas em SQL puro, que não passam pela extensão). */
export async function lojaAtualId(): Promise<string | null> {
  const { prisma } = await import("@/lib/db");
  return lojaDoContexto(prisma as unknown as PrismaClient);
}

/**
 * Trecho SQL "AND (coluna da loja é a atual ou vazia)" para relatórios em SQL puro.
 * Vazio quando não há loja no contexto (agendador, todasAsLojas).
 */
export async function sqlDaLoja(coluna: string) {
  const loja = await lojaAtualId();
  return loja ? Prisma.sql` AND (${Prisma.raw(coluna)} IS NULL OR ${Prisma.raw(coluna)} = ${loja})` : Prisma.empty;
}

/** Trecho SQL "AND coluna = empresa da estrutura atual" ("" na principal) para contas bancárias e outros da estrutura. */
export async function sqlDaEstrutura(coluna: string) {
  const { prisma } = await import("@/lib/db");
  const emp = await empresaDaEstrutura(prisma as unknown as PrismaClient);
  return Prisma.sql` AND ${Prisma.raw(coluna)} = ${emp}`;
}

/** Trecho SQL "AND (cadastro marcado para a loja atual ou para todas)" para as buscas em SQL puro de clientes e itens. */
export async function sqlDoGrupo(coluna: string) {
  const loja = await lojaAtualId();
  return loja ? Prisma.sql` AND (coalesce(cardinality(${Prisma.raw(coluna)}), 0) = 0 OR ${loja} = ANY(${Prisma.raw(coluna)}))` : Prisma.empty;
}

/**
 * Como sqlDoGrupo, para listas de produtos em SQL puro: na empresa que não vende produtos (só de serviços) não
 * devolve nenhum, igual ao filtro que o Prisma aplica ao modelo Produto.
 */
export async function sqlDeProdutos(colunaLojas: string) {
  const loja = await lojaAtualId();
  if (!loja) return Prisma.empty;
  const { prisma } = await import("@/lib/db");
  if (!(await lojaVendeProdutos(prisma as unknown as PrismaClient, loja))) return Prisma.sql` AND FALSE`;
  return sqlDoGrupo(colunaLojas);
}
