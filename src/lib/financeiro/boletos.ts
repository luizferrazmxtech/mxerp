import { randomBytes } from "node:crypto";
import { Prisma, type OrigemDocumento } from "@prisma/client";
import { prisma } from "@/lib/db";
import { proximoNumero } from "@/lib/sequencia";
import { diaSP, somarDias } from "@/lib/datas";
import { baixarLancamento } from "./lancamentos";
import { alinharClienteDaConta } from "./clienteDasContas";
import { ClienteInter, ESCOPOS_COBRANCA, explicar, idInterAtual, idInterDaEmpresa, lerConfigInter, mensagemErro, temCobranca, type ConfigInter, type RespostaInter } from "./inter";
import { LOJA_ATUAL } from "@/lib/empresa/loja";
import { resolverAvisosJaLancados } from "./avisoJaLancado";
import { dadosBoletoPdf, montarPdfBoleto } from "./boletoPdf";

/**
 * Boletos (BolePix) do Banco Inter pela API de Cobrança v3.
 *
 * - Parcela a receber cuja forma de pagamento está marcada como "boleto Inter" vira um boleto registrado no
 *   banco, com nosso número, linha digitável, Pix copia e cola e PDF.
 * - Quando o Inter informa que o boleto foi pago (webhook ou consulta de hora em hora), a conta a receber é
 *   baixada na data do pagamento, na conta do Inter, com a diferença em juros/desconto.
 * - Se a parcela some (venda editada, cancelada ou excluída) ou é recebida por outro meio, o boleto é cancelado no Inter.
 *
 * Contas a receber não são mais baixadas por valor/data do extrato: só pelo boleto (ou à mão).
 */

const API = "/cobranca/v3/cobrancas";
const D = (v: number) => new Prisma.Decimal(v.toFixed(2));
const iso = (d: Date) => d.toISOString().slice(0, 10);
const so = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
/**
 * Texto que vai para o registro do boleto (pagador e mensagem): só ASCII, como no padrão de registro bancário
 * (sem acentos, travessão, "nº", aspas curvas). Precaução: a mensagem com "nº" e travessão registrou normal no teste.
 */
export function textoBoleto(s: string | null | undefined, max: number) {
  return (s ?? "")
    .replace(/[º°]/g, "o").replace(/ª/g, "a").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/[\u2018\u2019\u00b4`]/g, "'").replace(/[\u201c\u201d]/g, '"')
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();
}

/** Situações em que o boleto ainda pode ser pago. */
export const ATIVOS = ["EMITINDO", "EM_PROCESSAMENTO", "A_RECEBER", "ATRASADO", "PROTESTO"];
export const ROTULO_BOLETO: Record<string, string> = {
  EMITINDO: "Registrando no Inter", EM_PROCESSAMENTO: "Em processamento no Inter", A_RECEBER: "Boleto emitido", ATRASADO: "Boleto vencido",
  PROTESTO: "Em protesto", RECEBIDO: "Boleto pago", MARCADO_RECEBIDO: "Marcado como recebido no Inter", CANCELADO: "Boleto cancelado",
  EXPIRADO: "Boleto expirado", FALHA_EMISSAO: "Falha na emissão", ERRO: "Não emitido",
};

export class BoletoError extends Error {}
/** O Inter ainda não terminou de registrar o boleto (o PDF e a linha digitável não saem; o Pix às vezes já sai). */
export class BoletoEmProcessamento extends BoletoError {}

type Ajustes = { emitirBoletos: boolean; boletosDesde: Date | null; multaPct: number; jurosMesPct: number; diasBaixa: number; mensagemBoleto: string | null; ambiente: string };

/**
 * Cliente da API + parâmetros dos boletos de uma integração do Inter (sem `interId`, a da loja atual; null = a
 * empresa não tem Inter). `null` quando a integração não existe ou não tem a permissão de cobrança.
 */
export async function contextoBoletos(cliente?: ClienteInter, interId?: string | null) {
  const id = interId === undefined ? (cliente?.configuracao.id ?? (await idInterAtual())) : interId;
  if (!id && !cliente) return null;
  const r = id ? await prisma.integracaoInter.findUnique({ where: { id } }) : null;
  const cfg: ConfigInter | null = cliente?.configuracao ?? (await lerConfigInter(id));
  if (!cfg || !temCobranca(cliente ? ESCOPOS_COBRANCA : cfg.escopos)) return null;
  const ajustes: Ajustes = {
    emitirBoletos: r?.emitirBoletos ?? true, boletosDesde: r?.boletosDesde ?? null,
    multaPct: Number(r?.multaPct ?? 2), jurosMesPct: Number(r?.jurosMesPct ?? 1), diasBaixa: r?.diasBaixa ?? 30,
    mensagemBoleto: r?.mensagemBoleto ?? null, ambiente: r?.ambiente ?? (cfg.base.includes("sandbox") ? "sandbox" : "producao"),
  };
  return { cliente: cliente ?? new ClienteInter(cfg), cfg, ajustes, interId: id ?? "inter" };
}
/** Integração que registrou o boleto (os antigos, de antes de ter uma por empresa, são da "inter"). */
const interDoBoleto = (b: { interId: string | null }) => b.interId ?? "inter";
/** Filtro dos boletos de uma integração. */
const boletosDoInter = (ctx: { interId: string }) => (ctx.interId === "inter" ? { OR: [{ interId: "inter" }, { interId: null }] } : { interId: ctx.interId });
/** O contexto certo para mexer num boleto: o recebido, se for da mesma integração; senão o da integração dele. */
async function contextoDoBoleto(b: { interId: string | null }, ctx?: Contexto | null) {
  if (ctx && ctx.interId === interDoBoleto(b)) return ctx;
  return contextoBoletos(undefined, interDoBoleto(b));
}
type Contexto = NonNullable<Awaited<ReturnType<typeof contextoBoletos>>>;

async function chamar(ctx: Contexto, metodo: "GET" | "POST" | "PUT", caminho: string, opts: { params?: Record<string, string | number>; json?: unknown } = {}) {
  return ctx.cliente.chamar(metodo, caminho, { ...opts, escopo: ESCOPOS_COBRANCA });
}
function falha(o: string, r: RespostaInter): never {
  let detalhe = r.corpo.slice(0, 400);
  try {
    const j = JSON.parse(r.corpo) as { title?: string; detail?: string; violacoes?: { razao?: string; propriedade?: string }[] };
    detalhe = [j.title, j.detail, ...(j.violacoes ?? []).map((v) => `${v.propriedade ?? ""}: ${v.razao ?? ""}`)].filter(Boolean).join(" · ") || detalhe;
  } catch { /* corpo não é JSON */ }
  throw new BoletoError(`Inter: ${o} (HTTP ${r.status}): ${r.status === 400 || r.status === 403 ? explicar({ ...r, corpo: detalhe }, ESCOPOS_COBRANCA) : detalhe}`);
}

/** Conta do ERP onde caem os recebimentos do Inter (a mesma do extrato). */
export async function contaDoInter(cfg: ConfigInter | null) {
  if (cfg?.contaBancariaId) return prisma.contaBancaria.findUniqueOrThrow({ where: { id: cfg.contaBancariaId } });
  const nome = cfg?.contaErp ?? "INTER MXTECH";
  return prisma.contaBancaria.upsert({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: nome } }, create: { nome, banco: "077" }, update: {} });
}

// ---------- pagador

type PessoaBoleto = {
  nome: string; documento: string | null; tipoPessoa: string; email: string | null; telefone: string | null; celular: string | null;
  logradouro: string | null; numero: string | null; complemento: string | null; bairro: string | null; cidade: string | null; uf: string | null; cep: string | null;
};

/** Monta o pagador do Inter a partir do cadastro do cliente; diz tudo o que falta de uma vez. */
export function pagadorInter(p: PessoaBoleto | null) {
  if (!p) throw new BoletoError("A conta não tem cliente: o boleto precisa de um pagador com CPF/CNPJ e endereço");
  const doc = so(p.documento);
  const cep = so(p.cep);
  const faltam = [
    !(doc.length === 11 || doc.length === 14) && "CPF/CNPJ",
    !p.logradouro?.trim() && "endereço",
    !p.cidade?.trim() && "cidade",
    !(p.uf ?? "").trim().match(/^[A-Za-z]{2}$/) && "UF",
    cep.length !== 8 && "CEP",
  ].filter(Boolean);
  if (faltam.length) throw new BoletoError(`Complete o cadastro de ${p.nome} para emitir o boleto: ${faltam.join(", ")}`);
  const fone = so(p.celular || p.telefone).replace(/^55(?=\d{10,11}$)/, "");
  return {
    cpfCnpj: doc, tipoPessoa: doc.length === 11 ? "FISICA" : "JURIDICA", nome: textoBoleto(p.nome, 100),
    endereco: textoBoleto(p.logradouro, 90), numero: textoBoleto(p.numero, 10) || undefined, complemento: textoBoleto(p.complemento, 30) || undefined,
    bairro: textoBoleto(p.bairro, 60) || undefined, cidade: textoBoleto(p.cidade, 60), uf: p.uf!.trim().toUpperCase(), cep,
    // um e-mail só (cadastro às vezes tem "a@x.com; b@y.com")
    email: (p.email ?? "").split(/[;,\s]+/).find((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) || undefined,
    ...(fone.length === 10 || fone.length === 11 ? { ddd: fone.slice(0, 2), telefone: fone.slice(2) } : {}),
  };
}

// ---------- emissão

const lancamentoComTudo = (id: string) =>
  prisma.lancamento.findUnique({ where: { id }, include: { pessoa: true, formaPagamento: true, boletos: { orderBy: { createdAt: "desc" } } } });

function descricaoParcela(l: { descricao: string; parcela: number; totalParcelas: number }) {
  return l.totalParcelas > 1 && !/\(\d+\/\d+\)/.test(l.descricao) ? `${l.descricao} (${l.parcela}/${l.totalParcelas})` : l.descricao;
}

/**
 * Registra o boleto de uma parcela no Inter. Se já houver um boleto ativo, devolve ele.
 * Erros de cadastro/API ficam gravados no boleto (situação ERRO) e voltam como exceção.
 */
export async function emitirBoleto(lancamentoId: string, opts: { cliente?: ClienteInter } = {}) {
  let l = await lancamentoComTudo(lancamentoId);
  // conta de venda/OS cujo cliente foi trocado depois de lançada: o boleto sai no nome do cliente atual
  if (l && !l.boletos.some((b) => ATIVOS.includes(b.situacao)) && (await alinharClienteDaConta(l))) l = await lancamentoComTudo(lancamentoId);
  if (!l) throw new BoletoError("Conta a receber não encontrada");
  // o boleto sai pelo Inter da empresa (CNPJ) da conta, nunca pelo de outra
  const ctx = await contextoBoletos(opts.cliente, opts.cliente ? undefined : await idInterDaEmpresa(l.empresaId));
  if (!ctx) throw new BoletoError("A empresa desta conta não tem o Banco Inter com a permissão de boletos: configure em Financeiro → Conciliação → Configurar Banco Inter (com a empresa escolhida no topo do menu)");
  if (l.tipo !== "RECEBER") throw new BoletoError("Boleto só para contas a receber");
  if (l.pagoEm) throw new BoletoError("Esta conta já foi recebida");
  const ativo = l.boletos.find((b) => ATIVOS.includes(b.situacao));
  if (ativo) return ativo;

  const valor = Number(l.valor);
  const hoje = diaSP();
  // o registro começa gravado (EMITINDO) antes de ir ao banco: dois cliques não geram dois boletos
  const reg = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Lancamento" WHERE id = ${lancamentoId} FOR NO KEY UPDATE`;
    const outro = await tx.boleto.findFirst({ where: { lancamentoId, situacao: { in: ATIVOS } } });
    if (outro) return { boleto: outro, novo: false };
    const seuNumero = String(await proximoNumero(tx, "BOLETO"));
    return { novo: true, boleto: await tx.boleto.create({ data: { lancamentoId, interId: ctx.interId, token: randomBytes(18).toString("base64url"), seuNumero, valor: l.valor, vencimento: l.vencimento, ambiente: ctx.ajustes.ambiente } }) };
  });
  if (!reg.novo) return reg.boleto;
  const b = reg.boleto;

  try {
    if (valor < 2.5) throw new BoletoError("O Inter só registra boletos a partir de R$ 2,50");
    if (l.vencimento < hoje) throw new BoletoError(`O vencimento (${l.vencimento.toLocaleDateString("pt-BR", { timeZone: "UTC" })}) já passou: altere a data da parcela para emitir o boleto`);
    const corpo = await corpoCobranca(l, b.seuNumero, ctx.ajustes);
    const r = await chamar(ctx, "POST", API, { json: corpo });
    console.info(`[boleto ${b.id}] POST ${API} (inter ${ctx.interId}) -> HTTP ${r.status} ${r.corpo.slice(0, 300)} | corpo ${JSON.stringify({ ...corpo, pagador: { ...corpo.pagador, cpfCnpj: "***" } })}`);
    if (r.status !== 200 && r.status !== 201) falha("não registrou o boleto", r);
    const { codigoSolicitacao } = JSON.parse(r.corpo) as { codigoSolicitacao?: string };
    if (!codigoSolicitacao) throw new BoletoError(`Inter: resposta sem código da cobrança: ${r.corpo.slice(0, 200)}`);
    await prisma.boleto.update({ where: { id: b.id }, data: { codigoSolicitacao, situacao: "EM_PROCESSAMENTO", erro: null } });
    // os dados do boleto (linha digitável, Pix) costumam sair na hora; se não, a consulta seguinte completa
    try { await atualizarBoleto(b.id, ctx); } catch { /* fica EM_PROCESSAMENTO */ }
    const final = await prisma.boleto.findUniqueOrThrow({ where: { id: b.id } });
    if (final.situacao === "EM_PROCESSAMENTO") conferirDepois(lancamentoId, opts.cliente);
    return final;
  } catch (e) {
    const m = e instanceof BoletoError ? e.message : mensagemErro(e);
    await prisma.boleto.update({ where: { id: b.id }, data: { situacao: "ERRO", erro: m.slice(0, 500) } });
    // falha de comunicação (tempo esgotado): o Inter pode ter registrado mesmo assim
    if (!(e instanceof BoletoError) && (await achouNoInter(b.id, ctx).catch(() => false))) return prisma.boleto.findUniqueOrThrow({ where: { id: b.id } });
    throw new BoletoError(m);
  }
}

/** Corpo do POST da cobrança (também usado no diagnóstico, para comparar boletos que saíram com os que travaram). */
export async function corpoCobranca(l: NonNullable<Awaited<ReturnType<typeof lancamentoComTudo>>>, seuNumero: string, a: Ajustes) {
  const valor = Number(l.valor);
  const pagador = pagadorInter(l.pessoa);
  // título agrupado: as vendas/OS que geraram as contas saem nas linhas 3 a 5 da mensagem do boleto
  const refs = l.origemTipo === "AGRUPAMENTO" ? (await (await import("./agrupar")).referenciasBoleto(l.id)).slice(0, 3) : [];
  return {
    seuNumero, valorNominal: Math.round(valor * 100) / 100, dataVencimento: iso(l.vencimento),
    numDiasAgenda: Math.max(0, Math.min(60, a.diasBaixa)), pagador,
    mensagem: {
      linha1: textoBoleto(descricaoParcela(l), 78), ...(a.mensagemBoleto ? { linha2: textoBoleto(a.mensagemBoleto, 78) } : {}),
      ...Object.fromEntries(refs.map((r, i) => [`linha${i + 3}`, textoBoleto(r, 78)])),
    },
    ...(a.multaPct > 0 ? { multa: { codigo: "PERCENTUAL", taxa: a.multaPct } } : {}),
    ...(a.jurosMesPct > 0 ? { mora: { codigo: "TAXAMENSAL", taxa: a.jurosMesPct } } : {}),
  };
}

/**
 * Diagnóstico de um boleto (só admin): o que está gravado, o corpo que o MXERP manda ao Inter para essa parcela e a
 * resposta crua da consulta no Inter. Serve para comparar um boleto que saiu com um que ficou em processamento.
 */
export async function diagnosticoBoleto(boletoId: string) {
  const b = await prisma.boleto.findUniqueOrThrow({ where: { id: boletoId } });
  const { pdf, token, ...gravado } = b; void pdf; void token;
  const ctx = await contextoDoBoleto(b, null);
  const l = b.lancamentoId ? await lancamentoComTudo(b.lancamentoId) : null;
  let corpo: unknown = null;
  try { corpo = l && ctx ? await corpoCobranca(l, b.seuNumero, ctx.ajustes) : null; } catch (e) { corpo = { erro: mensagemErro(e) }; }
  if (corpo && typeof corpo === "object" && "pagador" in corpo) (corpo as { pagador: { cpfCnpj?: string } }).pagador.cpfCnpj = "***";
  const inter = ctx && b.codigoSolicitacao
    ? await chamar(ctx, "GET", `${API}/${b.codigoSolicitacao}`).then((r) => ({ status: r.status, corpo: (() => { try { return JSON.parse(r.corpo); } catch { return r.corpo; } })() })).catch((e) => ({ erro: mensagemErro(e) }))
    : null;
  // todas as cobranças emitidas nesta conta do Inter nos últimos dias (por qualquer sistema): mostra se a conta
  // inteira está travada ou só este boleto
  const contaNoInter = ctx
    ? await chamar(ctx, "GET", API, { params: { dataInicial: iso(somarDias(diaSP(), -4)), dataFinal: iso(somarDias(diaSP(), 1)), filtrarDataPor: "EMISSAO", "paginacao.itensPorPagina": 100 } })
      .then((r) => {
        if (r.status !== 200) return { status: r.status, corpo: r.corpo.slice(0, 500) };
        const j = JSON.parse(r.corpo) as { cobrancas?: DetalheInter[] };
        return (j.cobrancas ?? []).map((d) => ({
          seuNumero: d.cobranca?.seuNumero, valor: d.cobranca?.valorNominal, emissao: d.cobranca?.dataEmissao, vencimento: d.cobranca?.dataVencimento,
          situacao: d.cobranca?.situacao, dataSituacao: d.cobranca?.dataSituacao, pagador: d.cobranca?.pagador?.nome,
          codigoBarras: !!d.boleto?.linhaDigitavel, pix: !!d.pix?.pixCopiaECola,
          // a cobrança como o Inter guardou (de qualquer sistema), para comparar campo a campo com a nossa
          cobranca: { ...d.cobranca, pagador: d.cobranca?.pagador ? { ...d.cobranca.pagador, cpfCnpj: "***" } : undefined },
        }));
      }).catch((e) => ({ erro: mensagemErro(e) }))
    : null;
  // webhook cadastrado no Inter e os avisos (callbacks) que o Inter mandou para esta cobrança: o Inter avisa a
  // emissão e as mudanças de situação por ali
  const json = (r: RespostaInter) => ({ status: r.status, corpo: (() => { try { return JSON.parse(r.corpo); } catch { return r.corpo.slice(0, 500); } })() });
  const webhook = ctx ? await chamar(ctx, "GET", `${API}/webhook`).then(json).catch((e) => ({ erro: mensagemErro(e) })) : null;
  const callbacks = ctx && b.codigoSolicitacao
    ? await chamar(ctx, "GET", `${API}/webhook/callbacks`, { params: { dataHoraInicio: new Date(b.createdAt.getTime() - 60000).toISOString(), dataHoraFim: new Date().toISOString(), codigoSolicitacao: b.codigoSolicitacao, tamanhoPagina: 50 } }).then(json).catch((e) => ({ erro: mensagemErro(e) }))
    : null;
  return {
    gravado, integracao: ctx ? { id: ctx.interId, base: ctx.cfg.base, conta: ctx.cfg.conta ?? null, ajustes: ctx.ajustes } : null,
    lancamento: l ? { id: l.id, empresaId: l.empresaId, descricao: l.descricao, createdAt: l.createdAt, forma: l.formaPagamento?.nome } : null,
    corpoEnviado: corpo, inter, webhook, callbacks, contaNoInter,
  };
}

/** A parcela deve virar boleto sozinha? (forma "boleto Inter", lançada depois de ligar os boletos, não migrada). */
export function deveEmitir(l: { tipo: string; pagoEm: Date | null; idLegado: string | null; createdAt: Date; formaPagamento: { boletoInter: boolean } | null }, a: Ajustes) {
  return l.tipo === "RECEBER" && !l.pagoEm && !l.idLegado && !!l.formaPagamento?.boletoInter && a.emitirBoletos && (!a.boletosDesde || l.createdAt >= a.boletosDesde);
}

/**
 * Depois de salvar uma venda/OS/conta: cancela no Inter os boletos de parcelas que sumiram e emite os das
 * parcelas novas. Nunca derruba o que chamou; devolve um aviso para mostrar.
 */
export async function boletosDoDocumento(alvo: { origemTipo: OrigemDocumento; origemId: string } | { lancamentoIds: string[] }, opts: { cliente?: ClienteInter; esperaMs?: number } = {}) {
  // os boletos soltos (de qualquer venda/OS) são cancelados pela rotina de hora em hora e aqui em segundo plano:
  // com vários travados no Inter, cada um custava consultas de até 30 s e o salvar ficava em "Salvando..."
  if (!process.env.VITEST) void (async () => cancelarOrfaos(opts.cliente ? await contextoBoletos(opts.cliente) : null))().catch(() => null);
  else await cancelarOrfaos(opts.cliente ? await contextoBoletos(opts.cliente) : null).catch(() => null);
  // o salvar não espera o Inter além do limite: o que faltar continua registrando em segundo plano
  const esperaMs = opts.esperaMs ?? (process.env.VITEST ? 0 : 20000);
  const trabalho = emitirDoDocumento(alvo, opts);
  if (!esperaMs) return trabalho;
  let relogio: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<{ emitidos: number; erros: string[] }>((ok) => {
    relogio = setTimeout(() => ok({ emitidos: 0, erros: ["o Banco Inter está demorando para responder; o boleto continua sendo registrado e aparece na conta em alguns minutos"] }), esperaMs);
  });
  try { return await Promise.race([trabalho, limite]); } finally { clearTimeout(relogio); }
}

async function emitirDoDocumento(alvo: { origemTipo: OrigemDocumento; origemId: string } | { lancamentoIds: string[] }, opts: { cliente?: ClienteInter }) {
  try {
    const where = "origemTipo" in alvo ? { origemTipo: alvo.origemTipo, origemId: alvo.origemId } : { id: { in: alvo.lancamentoIds } };
    const ls = await prisma.lancamento.findMany({ where: { ...where, tipo: "RECEBER", pagoEm: null }, include: { formaPagamento: true, boletos: true }, orderBy: [{ vencimento: "asc" }, { parcela: "asc" }] });
    let emitidos = 0; const erros: string[] = [];
    const porEmpresa = new Map<string, Contexto | null>();
    for (const l of ls) {
      // cada parcela pelo Inter da empresa dela
      const chave = l.empresaId ?? "";
      if (!porEmpresa.has(chave)) porEmpresa.set(chave, await contextoBoletos(opts.cliente, opts.cliente ? undefined : await idInterDaEmpresa(l.empresaId)));
      const ctx = porEmpresa.get(chave);
      if (!ctx) continue;
      if (!deveEmitir(l, ctx.ajustes) || l.boletos.some((b) => ATIVOS.includes(b.situacao) || b.situacao === "ERRO")) continue;
      try { await emitirBoleto(l.id, { cliente: ctx.cliente }); emitidos++; } catch (e) { erros.push(e instanceof Error ? e.message : String(e)); }
    }
    return { emitidos, erros };
  } catch (e) {
    return { emitidos: 0, erros: [mensagemErro(e)] };
  }
}

/** Texto curto para acrescentar à mensagem de uma ação. */
export function avisoBoletos(r: { emitidos: number; erros: string[] }) {
  return [r.emitidos ? `${r.emitidos} boleto(s) registrado(s) no Inter.` : "", r.erros.length ? `Boleto não emitido: ${[...new Set(r.erros)][0]}` : ""].filter(Boolean).join(" ");
}

// ---------- consulta, baixa e cancelamento

type DetalheInter = {
  cobranca?: {
    codigoSolicitacao?: string; seuNumero?: string; situacao?: string; dataSituacao?: string; valorNominal?: string | number; valorTotalRecebido?: string | number;
    origemRecebimento?: string; dataEmissao?: string; dataVencimento?: string; pagador?: { nome?: string; cpfCnpj?: string };
  };
  boleto?: { nossoNumero?: string; codigoBarras?: string; linhaDigitavel?: string };
  pix?: { txid?: string; pixCopiaECola?: string };
};

export const MOTIVO_AVISO: Record<string, string> = {
  NAO_EMITIDO: "Boleto não foi emitido pelo MXERP",
  SEM_CONTA: "A conta a receber deste boleto foi excluída",
  CONTA_JA_PAGA: "A conta já estava baixada por outro meio (possível pagamento em dobro)",
};

/** Campos do aviso tirados da cobrança do Inter (pagador, valores, datas). */
export function dadosDoAviso(d: DetalheInter) {
  const c = d.cobranca ?? {};
  const num = (v: string | number | undefined) => (v == null || v === "" || isNaN(Number(v)) ? null : D(Number(v)));
  const dia = (s: string | undefined) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? new Date(`${s.slice(0, 10)}T00:00:00Z`) : null);
  return {
    seuNumero: c.seuNumero ?? null, nossoNumero: d.boleto?.nossoNumero ?? null,
    pagadorNome: c.pagador?.nome?.slice(0, 200) ?? null, pagadorDocumento: so(c.pagador?.cpfCnpj) || null,
    valor: num(c.valorNominal), valorRecebido: num(c.valorTotalRecebido),
    pagoEm: dia(c.dataSituacao), vencimento: dia(c.dataVencimento), origemRecebimento: c.origemRecebimento ?? null,
  };
}

/**
 * Boleto pago no Inter que não baixou nenhuma conta: vira um aviso para alguém lançar o recebimento, baixar a
 * conta certa ou explicar (ex.: devolvido ao cliente). Um aviso por boleto; repetir a consulta não duplica.
 * `interId`: a integração (conta do Inter) onde foi pago; o aviso fica na empresa dona dela.
 * `baixar`: boleto de fora (Gestão Click) que bate com uma conta em aberto (CPF/CNPJ, valor e vencimento) já baixa
 * a conta; a busca retroativa passa false para mostrar a prévia antes.
 */
async function registrarAviso(motivo: keyof typeof MOTIVO_AVISO, d: DetalheInter, extra: { boletoId?: string; lancamentoId?: string | null; interId?: string | null; baixar?: boolean; cliente?: ClienteInter } = {}) {
  const c = d.cobranca ?? {};
  if (!c.codigoSolicitacao) return null;
  const { empresaDoInter } = await import("./boletoDeFora");
  const interId = extra.interId ?? null;
  const onde = interId ? { interId, empresaId: await empresaDoInter(interId) } : {};
  const dados = dadosDoAviso(d);
  const aviso = await prisma.avisoBoleto.upsert({
    where: { codigoSolicitacao: c.codigoSolicitacao },
    // já existia: só completa o que os avisos antigos não guardavam
    update: { ...(dados.vencimento ? { vencimento: dados.vencimento } : {}), ...onde },
    create: { codigoSolicitacao: c.codigoSolicitacao, motivo, boletoId: extra.boletoId ?? null, lancamentoId: extra.lancamentoId ?? null, ...dados, ...onde },
  });
  if (motivo === "NAO_EMITIDO" && !aviso.resolvidoEm) {
    // boleto de fora (ex.: Gestão Click) cujo recebimento já está lançado aqui: o aviso já nasce resolvido
    await resolverAvisosJaLancados([aviso.id]);
    // senão, a parcela em aberto do mesmo cliente, valor e vencimento do boleto é baixada
    if (extra.baixar !== false) await (await import("./boletoDeFora")).baixarBoletosDeFora([aviso.id], { soCertas: true, cliente: extra.cliente }).catch(() => null);
  }
  return aviso;
}

/** Grava o que o Inter disse do boleto e, se foi pago, baixa a conta a receber na data do pagamento. */
export async function aplicarDetalhe(boletoId: string, d: DetalheInter, ctx: Pick<Contexto, "cfg"> | null) {
  const b = await prisma.boleto.findUniqueOrThrow({ where: { id: boletoId } });
  const contaAntes = b.lancamentoId ? await prisma.lancamento.findUnique({ where: { id: b.lancamentoId }, select: { id: true, pagoEm: true, transacao: { select: { documento: true } } } }) : null;
  const c = d.cobranca ?? {};
  const situacao = c.situacao || b.situacao;
  const recebido = situacao === "RECEBIDO";
  const pagoEm = recebido && c.dataSituacao ? new Date(`${c.dataSituacao.slice(0, 10)}T00:00:00Z`) : b.pagoEm;
  const valorRecebido = recebido && c.valorTotalRecebido != null ? Number(c.valorTotalRecebido) : null;
  const atualizado = await prisma.boleto.update({
    where: { id: b.id },
    data: {
      situacao, erro: b.lancamentoId ? null : b.erro, // o solto guarda o motivo (troca, cancelamento pendente)
      nossoNumero: d.boleto?.nossoNumero || b.nossoNumero, linhaDigitavel: d.boleto?.linhaDigitavel || b.linhaDigitavel, codigoBarras: d.boleto?.codigoBarras || b.codigoBarras,
      txid: d.pix?.txid || b.txid, pixCopiaECola: d.pix?.pixCopiaECola || b.pixCopiaECola,
      ...(recebido ? { pagoEm, valorRecebido: valorRecebido != null ? D(valorRecebido) : b.valorRecebido, origemRecebimento: c.origemRecebimento ?? b.origemRecebimento } : {}),
    },
  });
  if (recebido && b.lancamentoId && pagoEm) await baixarPeloBoleto(atualizado.id, ctx?.cfg ?? null);
  if (recebido && b.situacao !== "RECEBIDO") {
    const docs = [atualizado.nossoNumero, atualizado.txid].filter(Boolean);
    if (!contaAntes) await registrarAviso("SEM_CONTA", d, { boletoId: b.id, interId: interDoBoleto(b) });
    // já estava paga, e não pela entrada do extrato deste mesmo boleto
    else if (contaAntes.pagoEm && !(contaAntes.transacao?.documento && docs.includes(contaAntes.transacao.documento))) {
      await registrarAviso("CONTA_JA_PAGA", d, { boletoId: b.id, lancamentoId: contaAntes.id, interId: interDoBoleto(b) });
    }
  }
  return atualizado;
}

/** Baixa a conta a receber do boleto pago (se ainda estiver em aberto) e amarra a entrada do extrato, se já veio. */
export async function baixarPeloBoleto(boletoId: string, cfg: ConfigInter | null) {
  const b = await prisma.boleto.findUniqueOrThrow({ where: { id: boletoId }, include: { lancamento: true } });
  if (!b.lancamento || !b.pagoEm) return false;
  const conta = await contaDoInter(cfg);
  const docs = [b.nossoNumero, b.txid].filter((x): x is string => !!x);
  const transacao = docs.length
    ? await prisma.transacaoBancaria.findFirst({ where: { contaBancariaId: conta.id, documento: { in: docs }, valor: { gt: 0 } } })
    : null;
  return prisma.$transaction(async (tx) => {
    const l = await tx.lancamento.findUniqueOrThrow({ where: { id: b.lancamento!.id } });
    let baixou = false;
    if (!l.pagoEm) {
      const recebido = b.valorRecebido != null ? Number(b.valorRecebido) : Number(l.valor);
      const dif = Math.round((recebido - Number(l.valor)) * 100) / 100;
      await baixarLancamento(tx, l.id, { data: b.pagoEm!, contaBancariaId: conta.id, juros: Math.max(0, dif), desconto: Math.max(0, -dif), valorPago: recebido });
      baixou = true;
    }
    if (transacao && transacao.situacao === "PENDENTE" && (!l.transacaoId || l.transacaoId === transacao.id)) {
      await tx.lancamento.update({ where: { id: l.id }, data: { transacaoId: transacao.id } });
      await tx.transacaoBancaria.update({ where: { id: transacao.id }, data: { situacao: "CONCILIADA" } });
    }
    return baixou;
  });
}

/** Consulta um boleto no Inter e grava. */
export async function atualizarBoleto(boletoId: string, ctx?: Contexto | null) {
  const b = await prisma.boleto.findUniqueOrThrow({ where: { id: boletoId } });
  ctx = await contextoDoBoleto(b, ctx);
  if (!ctx) throw new BoletoError("Integração com o Banco Inter sem a permissão de boletos");
  if (!b.codigoSolicitacao) return b;
  const r = await chamar(ctx, "GET", `${API}/${b.codigoSolicitacao}`);
  if (r.status !== 200) falha("não consultou o boleto", r);
  return aplicarDetalhe(b.id, JSON.parse(r.corpo) as DetalheInter, ctx);
}

/** Cancela o boleto no Inter (venda alterada/cancelada, conta recebida por outro meio). */
export async function cancelarBoleto(boletoId: string, motivo: string, ctx?: Contexto | null) {
  const b = await prisma.boleto.findUniqueOrThrow({ where: { id: boletoId } });
  if (!ATIVOS.includes(b.situacao) && b.situacao !== "ERRO") return b;
  if (!b.codigoSolicitacao) return prisma.boleto.update({ where: { id: b.id }, data: { situacao: "CANCELADO" } });
  ctx = await contextoDoBoleto(b, ctx);
  if (!ctx) throw new BoletoError("Integração com o Banco Inter sem a permissão de boletos");
  const r = await chamar(ctx, "POST", `${API}/${b.codigoSolicitacao}/cancelar`, { json: { motivoCancelamento: motivo.slice(0, 50) } });
  if (r.status === 200 || r.status === 202 || r.status === 204) return prisma.boleto.update({ where: { id: b.id }, data: { situacao: "CANCELADO", erro: null } });
  // pode já ter sido pago ou cancelado no banco: consulta e grava o que for
  const atual = await atualizarBoleto(b.id, ctx).catch(() => null);
  if (atual && !ATIVOS.includes(atual.situacao)) return atual;
  // o Inter não cancela enquanto processa: o boleto sai da parcela e a rotina de hora em hora cancela no banco
  // assim que ele terminar (cancelarOrfaos). A parcela fica livre para emitir outro.
  if ((atual?.situacao ?? b.situacao) === "EM_PROCESSAMENTO" || /EM_PROCESSAMENTO/.test(r.corpo)) {
    return prisma.boleto.update({ where: { id: b.id }, data: { lancamentoId: null, lancamentoPendenteId: b.lancamentoId ?? b.lancamentoPendenteId, erro: `Cancelamento pendente: o Inter só deixa cancelar quando terminar o processamento (${motivo})`.slice(0, 500) } });
  }
  falha("não cancelou o boleto", r);
}

/**
 * Boletos soltos da parcela (parcela apagada, venda editada/excluída, ou trocados/cancelados enquanto o Inter
 * processava): cancela no Inter. Exceção: o que foi trocado por estar travado e que o Inter acabou registrando
 * volta para a parcela, se ela ainda não tiver boleto bom; os travados dela é que saem e são cancelados.
 */
async function cancelarOrfaos(ctx: Contexto | null, soDesteInter = false) {
  const orfaos = await prisma.boleto.findMany({ where: { lancamentoId: null, situacao: { in: ATIVOS }, ...(soDesteInter && ctx ? boletosDoInter(ctx) : {}) }, orderBy: { createdAt: "asc" } });
  let n = 0;
  for (const b of orfaos) {
    try { if (await resolverSolto(b.id, ctx)) n++; }
    catch (e) { await prisma.boleto.update({ where: { id: b.id }, data: { erro: `Cancelamento pendente: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500) } }); }
  }
  return n;
}

/** Situações de boleto que já resolvem a parcela (o cliente tem um boleto para pagar, ou já pagou). */
const BOM = ["A_RECEBER", "ATRASADO", "PROTESTO", "RECEBIDO", "MARCADO_RECEBIDO"];

/**
 * Um boleto solto: se o Inter registrou e a parcela de onde ele saiu continua sem boleto bom (e com o mesmo valor e
 * vencimento), ele volta para ela; senão é cancelado no Inter. Devolve true se cancelou.
 */
async function resolverSolto(boletoId: string, ctx: Contexto | null) {
  let b = await prisma.boleto.findUniqueOrThrow({ where: { id: boletoId } });
  if (b.lancamentoId || !ATIVOS.includes(b.situacao)) return false;
  if (b.lancamentoPendenteId && b.codigoSolicitacao) {
    b = await atualizarBoleto(b.id, ctx);
    if (!ATIVOS.includes(b.situacao)) return false; // falhou ou foi cancelado/pago no próprio Inter
    if (b.situacao === "EM_PROCESSAMENTO") return false; // o Inter não deixa cancelar ainda; a próxima consulta decide
    if (await devolverParaParcela(b.id, b.lancamentoPendenteId!)) return false;
  }
  const r = await cancelarBoleto(b.id, "Parcela alterada ou cancelada no ERP", ctx);
  return r?.situacao === "CANCELADO";
}

/** Devolve à parcela um boleto que o Inter registrou depois de ter sido trocado; solta os travados dela. */
async function devolverParaParcela(boletoId: string, lancamentoId: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Lancamento" WHERE id = ${lancamentoId} FOR NO KEY UPDATE`;
    const b = await tx.boleto.findUniqueOrThrow({ where: { id: boletoId } });
    const l = await tx.lancamento.findUnique({ where: { id: lancamentoId }, include: { boletos: true } });
    if (!l || l.pagoEm || l.tipo !== "RECEBER" || !l.valor.equals(b.valor) || l.vencimento.getTime() !== b.vencimento.getTime()) return false;
    // só volta se a parcela recebeu outro boleto depois deste (troca) e nenhum deles saiu bom
    if (!l.boletos.some((x) => x.createdAt > b.createdAt) || l.boletos.some((x) => BOM.includes(x.situacao))) return false;
    for (const x of l.boletos.filter((x) => ATIVOS.includes(x.situacao))) {
      await tx.boleto.update({ where: { id: x.id }, data: { lancamentoId: null, lancamentoPendenteId: lancamentoId, erro: `Substituído pelo boleto nº ${b.seuNumero}, que o Inter registrou: será cancelado no Inter quando sair do processamento` } });
    }
    await tx.boleto.update({ where: { id: b.id }, data: { lancamentoId, lancamentoPendenteId: null, erro: null } });
    return true;
  });
}

/** Minutos em processamento no Inter até o sistema trocar o boleto sozinho, e quantos boletos tenta por parcela. */
export const TROCA_APOS_MIN = 10;
export const MAX_TENTATIVAS = 4;
/** Troca manual ("Emitir outro") liberada a partir de: */
export const TROCA_MANUAL_MIN = 5;

/** Quantos boletos já foram mandados ao Inter para a parcela (os dela e os que saíram dela). */
export async function tentativasDaParcela(lancamentoId: string) {
  return prisma.boleto.count({ where: { codigoSolicitacao: { not: null }, OR: [{ lancamentoId }, { lancamentoPendenteId: lancamentoId }] } });
}

/** Solta da parcela o boleto travado em processamento e emite outro (o antigo é cancelado ou volta, ver resolverSolto). */
export async function trocarBoletoTravado(boletoId: string, opts: { cliente?: ClienteInter; motivo?: string } = {}) {
  const b = await prisma.boleto.findUniqueOrThrow({ where: { id: boletoId } });
  if (!b.lancamentoId || b.situacao !== "EM_PROCESSAMENTO") return null;
  const solto = await prisma.boleto.updateMany({ where: { id: b.id, lancamentoId: b.lancamentoId, situacao: "EM_PROCESSAMENTO" }, data: { lancamentoId: null, lancamentoPendenteId: b.lancamentoId, erro: opts.motivo ?? "Substituído por outro boleto: será cancelado no Inter quando sair do processamento (ou volta para a parcela, se o Inter registrar antes do novo)" } });
  if (!solto.count) return null;
  return emitirBoleto(b.lancamentoId, { cliente: opts.cliente });
}

/**
 * Parcelas com boleto parado em processamento: consulta o Inter; o que foi trocado e acabou registrando volta;
 * o que passou de TROCA_APOS_MIN minutos ainda em processamento é trocado sozinho (até MAX_TENTATIVAS por parcela).
 */
export async function cuidarDosTravados(lancamentoIds: string[], ctx?: Contexto | null) {
  if (!lancamentoIds.length) return;
  // o pedido ao Inter deu erro (tempo esgotado) mas o Inter registrou mesmo assim: acha pelo "seu número"
  const semCodigo = await prisma.boleto.findMany({ where: { lancamentoId: { in: lancamentoIds }, codigoSolicitacao: null, situacao: { in: ["ERRO", "CANCELADO"] }, createdAt: { gte: new Date(Date.now() - 4 * 86400000) } }, select: { id: true }, take: 10 });
  for (const x of semCodigo) await achouNoInter(x.id, ctx ?? null).catch(() => null);
  const soltos = await prisma.boleto.findMany({ where: { lancamentoId: null, lancamentoPendenteId: { in: lancamentoIds }, situacao: { in: ATIVOS } }, select: { id: true }, orderBy: { createdAt: "asc" }, take: 20 });
  for (const s of soltos) await resolverSolto(s.id, ctx ?? null).catch(() => null);
  const presos = await prisma.boleto.findMany({ where: { lancamentoId: { in: lancamentoIds }, situacao: "EM_PROCESSAMENTO", codigoSolicitacao: { not: null } }, take: 20 });
  for (const p of presos) {
    const b = await atualizarBoleto(p.id, ctx).catch(() => p);
    if (b.situacao !== "EM_PROCESSAMENTO" || !b.lancamentoId || Date.now() - b.createdAt.getTime() < TROCA_APOS_MIN * 60000) continue;
    if ((await tentativasDaParcela(b.lancamentoId)) >= MAX_TENTATIVAS) continue;
    const lanc = await prisma.lancamento.findUnique({ where: { id: b.lancamentoId }, select: { pagoEm: true, vencimento: true } });
    if (!lanc || lanc.pagoEm || lanc.vencimento < diaSP()) continue;
    await trocarBoletoTravado(b.id, { cliente: ctx?.cliente, motivo: `Trocado sozinho: ${TROCA_APOS_MIN} minutos em processamento no Inter. Será cancelado no Inter quando sair do processamento (ou volta para a parcela, se o Inter registrar antes do novo)` }).catch(() => null);
  }
}

/**
 * Boleto que ficou sem o código do Inter (o pedido deu erro, ex.: tempo esgotado) e foi dado como não emitido:
 * procura no Inter pelo "seu número". Se o Inter registrou, o boleto passa a ser acompanhado como solto da parcela
 * (volta para ela se a parcela não tiver boleto bom; senão é cancelado no Inter, para o cliente não receber dois).
 */
async function achouNoInter(boletoId: string, ctx: Contexto | null) {
  const b = await prisma.boleto.findUniqueOrThrow({ where: { id: boletoId } });
  if (b.codigoSolicitacao || !b.lancamentoId) return false;
  ctx = await contextoDoBoleto(b, ctx);
  if (!ctx) return false;
  const r = await chamar(ctx, "GET", API, { params: { dataInicial: iso(somarDias(diaSP(b.createdAt), -1)), dataFinal: iso(somarDias(diaSP(), 1)), filtrarDataPor: "EMISSAO", seuNumero: b.seuNumero, "paginacao.itensPorPagina": 10 } });
  if (r.status !== 200) return false;
  const achou = ((JSON.parse(r.corpo) as { cobrancas?: DetalheInter[] }).cobrancas ?? []).find((d) => d.cobranca?.seuNumero === b.seuNumero && d.cobranca?.codigoSolicitacao);
  if (!achou) return false;
  const lancamentoId = b.lancamentoId;
  const outros = await prisma.boleto.count({ where: { lancamentoId, id: { not: b.id }, situacao: { in: ATIVOS } } });
  await prisma.boleto.update({ where: { id: b.id }, data: { codigoSolicitacao: achou.cobranca!.codigoSolicitacao, ...(outros ? { lancamentoId: null, lancamentoPendenteId: lancamentoId } : {}), erro: outros ? "O Inter registrou este boleto apesar do erro na emissão" : null } });
  await aplicarDetalhe(b.id, achou, ctx);
  if (outros) await resolverSolto(b.id, ctx);
  return true;
}

/** Depois de emitir um boleto que ficou em processamento: confere de novo daqui a alguns minutos (sem esperar a rotina de hora em hora). */
function conferirDepois(lancamentoId: string, cliente?: ClienteInter) {
  if (process.env.VITEST) return;
  for (const min of [3, TROCA_APOS_MIN + 0.5, 2 * TROCA_APOS_MIN + 1, 3 * TROCA_APOS_MIN + 1.5]) {
    setTimeout(() => {
      contextoDoLancamento(lancamentoId, cliente).then((ctx) => cuidarDosTravados([lancamentoId], ctx)).catch(() => null);
    }, min * 60000).unref?.();
  }
}

async function contextoDoLancamento(lancamentoId: string, cliente?: ClienteInter) {
  const l = await prisma.lancamento.findUnique({ where: { id: lancamentoId }, select: { empresaId: true } });
  return l ? contextoBoletos(cliente, cliente ? undefined : await idInterDaEmpresa(l.empresaId)) : null;
}

/** Recebimento à mão de uma conta com boleto em aberto: cancela o boleto para o cliente não pagar duas vezes. */
export async function cancelarBoletosDoLancamento(lancamentoId: string, motivo = "Recebido por outro meio", opts: { cliente?: ClienteInter } = {}) {
  const bs = await prisma.boleto.findMany({ where: { lancamentoId, situacao: { in: ATIVOS } } });
  if (!bs.length) return 0;
  const ctx = opts.cliente ? await contextoBoletos(opts.cliente) : null;
  let n = 0;
  for (const b of bs) {
    try { await cancelarBoleto(b.id, motivo, ctx); n++; }
    catch (e) { await prisma.boleto.update({ where: { id: b.id }, data: { erro: `Cancelamento pendente: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500) } }); }
  }
  return n;
}

/** O Inter recusa o PDF (HTTP 400) enquanto a cobrança ainda está sendo processada do lado dele. */
const emProcessamentoNoInter = (r: RespostaInter, situacao?: string) =>
  (r.status === 400 && /processamento/i.test(r.corpo)) || (r.status >= 500 && (situacao === "EM_PROCESSAMENTO" || situacao === "EMITINDO"));
const esperar = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/**
 * PDF do boleto (fica guardado depois da primeira vez). Se o Inter ainda estiver processando a cobrança, consulta
 * a situação, espera um pouco e tenta de novo; se não sair, explica em vez de culpar as permissões.
 */
export async function pdfBoleto(boletoId: string, ctx?: Contexto | null) {
  let b = await prisma.boleto.findUniqueOrThrow({ where: { id: boletoId } });
  if (b.pdf) return Buffer.from(b.pdf);
  if (!b.codigoSolicitacao) throw new BoletoError("Boleto não registrado no Inter");
  ctx = await contextoDoBoleto(b, ctx);
  if (!ctx) throw new BoletoError("Integração com o Banco Inter sem a permissão de boletos");
  let r = await chamar(ctx, "GET", `${API}/${b.codigoSolicitacao}/pdf`);
  for (let tentativa = 0; (emProcessamentoNoInter(r, b.situacao) || r.status >= 500) && tentativa < 2; tentativa++) {
    b = (await atualizarBoleto(b.id, ctx).catch(() => null)) ?? b;
    if (!ATIVOS.includes(b.situacao)) break; // cancelado, expirado, pago ou falhou: não adianta insistir
    await esperar(2500);
    r = await chamar(ctx, "GET", `${API}/${b.codigoSolicitacao}/pdf`);
  }
  if (emProcessamentoNoInter(r, b.situacao)) {
    const sit = ROTULO_BOLETO[b.situacao] ?? b.situacao;
    if (!ATIVOS.includes(b.situacao)) throw new BoletoError(`O Banco Inter não gera o PDF deste boleto: situação no Inter "${sit}".`);
    // o registro do boleto na rede bancária é assíncrono e pode ficar para o próximo dia útil (fim de semana,
    // feriado, fora do horário); o Pix do BolePix costuma sair antes
    throw new BoletoEmProcessamento(`O Banco Inter ainda está registrando este boleto (situação no Inter: ${sit}) e só libera o PDF e a linha digitável quando termina. Se passar de ${TROCA_APOS_MIN} minutos, o sistema emite outro boleto sozinho.`);
  }
  if (r.status !== 200) {
    // o Inter registrou (tem código de barras) mas o PDF dele falhou: monta o boleto aqui, com o mesmo código de
    // barras; não fica guardado, para a próxima vez tentar de novo o do Inter
    if (r.status >= 500 && ATIVOS.includes(b.situacao) && b.situacao !== "EMITINDO" && b.situacao !== "EM_PROCESSAMENTO") {
      const dados = await dadosBoletoPdf(b.id, ctx.ajustes).catch(() => null);
      if (dados) {
        console.warn(`[boleto ${b.id}] PDF do Inter falhou (HTTP ${r.status} ${r.corpo.slice(0, 200)}): PDF montado pelo MXERP`);
        return montarPdfBoleto(dados);
      }
    }
    falha("não gerou o PDF do boleto", r);
  }
  const { pdf } = JSON.parse(r.corpo) as { pdf?: string };
  if (!pdf) throw new BoletoError("Inter: PDF ainda não disponível, tente de novo em instantes");
  const bytes = Buffer.from(pdf, "base64");
  // o PDF saiu: o registro terminou, então a situação gravada (ainda "em processamento") é atualizada também
  if (b.situacao === "EMITINDO" || b.situacao === "EM_PROCESSAMENTO") b = (await atualizarBoleto(b.id, ctx).catch(() => null)) ?? b;
  if (ATIVOS.includes(b.situacao) && b.situacao !== "EMITINDO" && b.situacao !== "EM_PROCESSAMENTO") await prisma.boleto.update({ where: { id: b.id }, data: { pdf: bytes } });
  return bytes;
}

/**
 * Antes de mostrar as parcelas (venda, OS, conta): consulta no Inter os boletos delas que ainda estão em
 * processamento, para a tela não ficar mostrando "em processamento" de um boleto que o banco já liberou.
 * Espera no máximo alguns segundos; o que não der tempo fica para a consulta de hora em hora.
 */
export async function atualizarEmProcessamento(lancamentoIds: string[], esperaMs = 4000) {
  if (!lancamentoIds.length) return;
  const [presos, soltos] = await Promise.all([
    prisma.boleto.count({ where: { lancamentoId: { in: lancamentoIds }, OR: [{ situacao: "EM_PROCESSAMENTO" }, { situacao: { in: ["ERRO", "CANCELADO"] }, codigoSolicitacao: null, createdAt: { gte: new Date(Date.now() - 4 * 86400000) } }] } }),
    prisma.boleto.count({ where: { lancamentoId: null, lancamentoPendenteId: { in: lancamentoIds }, situacao: { in: ATIVOS } } }),
  ]);
  if (!presos && !soltos) return;
  // por parcela, cada uma pelo Inter da empresa dela; o que não terminar no tempo continua em segundo plano
  const todos = Promise.all(lancamentoIds.map((id) => contextoDoLancamento(id).then((ctx) => cuidarDosTravados([id], ctx)).catch(() => null)));
  await Promise.race([todos, esperar(esperaMs)]);
}

// ---------- rotina de hora em hora e webhook

/**
 * Consulta no Inter os boletos que mudaram de situação nos últimos dias (pagos, vencidos, cancelados), baixa
 * as contas pagas, completa os que ficaram em processamento, cancela os órfãos e emite os que faltaram.
 */
export async function sincronizarBoletos(opts: { dias?: number; cliente?: ClienteInter; interId?: string | null } = {}) {
  const ctx = await contextoBoletos(opts.cliente, opts.interId);
  if (!ctx) return null;
  const res = { consultados: 0, baixados: 0, emitidos: 0, cancelados: 0, avisos: 0, erros: [] as string[] };
  const inicio0 = new Date();
  try {
    res.cancelados = await cancelarOrfaos(ctx, true);

    // 1) mudanças de situação no período, em páginas
    const fim = diaSP();
    const inicio = somarDias(fim, -(opts.dias ?? 5));
    const nossos = new Map((await prisma.boleto.findMany({ where: { codigoSolicitacao: { not: null }, createdAt: { gte: somarDias(inicio, -400) }, ...boletosDoInter(ctx) }, select: { id: true, codigoSolicitacao: true, situacao: true, lancamentoId: true } })).map((b) => [b.codigoSolicitacao!, b]));
    for (let pagina = 0; ; pagina++) {
      const r = await chamar(ctx, "GET", API, { params: { dataInicial: iso(inicio), dataFinal: iso(fim), filtrarDataPor: "SITUACAO", "paginacao.paginaAtual": pagina, "paginacao.itensPorPagina": 1000 } });
      if (r.status !== 200) falha("não listou os boletos", r);
      const j = JSON.parse(r.corpo) as { cobrancas?: DetalheInter[]; totalPaginas?: number; ultimaPagina?: boolean };
      for (const d of j.cobrancas ?? []) {
        const cs = d.cobranca?.codigoSolicitacao ?? "";
        const b = nossos.get(cs) ?? (cs ? await prisma.boleto.findUnique({ where: { codigoSolicitacao: cs }, select: { id: true, codigoSolicitacao: true, situacao: true, lancamentoId: true } }) : null);
        if (!b) {
          // pago no Inter, mas não foi emitido por aqui (app do banco, outro sistema)
          if (d.cobranca?.situacao === "RECEBIDO" && !(await prisma.avisoBoleto.findUnique({ where: { codigoSolicitacao: cs }, select: { id: true } }))) {
            await registrarAviso("NAO_EMITIDO", d, { interId: ctx.interId, cliente: ctx.cliente });
          }
          continue;
        }
        res.consultados++;
        const antes = b.lancamentoId ? await prisma.lancamento.findUnique({ where: { id: b.lancamentoId }, select: { pagoEm: true } }) : null;
        await aplicarDetalhe(b.id, d, ctx);
        if (antes && !antes.pagoEm && d.cobranca?.situacao === "RECEBIDO") res.baixados++;
      }
      if (j.ultimaPagina !== false && (j.totalPaginas ?? 1) <= pagina + 1) break;
    }

    // 2) os que ficaram sem linha digitável (registro assíncrono) ou travados no meio da emissão
    const incompletos = await prisma.boleto.findMany({ where: { AND: [boletosDoInter(ctx), { OR: [{ situacao: "EM_PROCESSAMENTO" }, { situacao: { in: ["A_RECEBER", "ATRASADO"] }, linhaDigitavel: null }] }] }, take: 50 });
    for (const b of incompletos) { try { await atualizarBoleto(b.id, ctx); } catch (e) { res.erros.push(e instanceof Error ? e.message : String(e)); } }
    const travados = await prisma.boleto.findMany({ where: { situacao: "EMITINDO", codigoSolicitacao: null, createdAt: { lt: new Date(Date.now() - 10 * 60000) }, ...boletosDoInter(ctx) }, take: 20 });
    for (const b of travados) await recuperarTravado(b.id, b.seuNumero, b.createdAt, ctx).catch((e) => res.erros.push(e instanceof Error ? e.message : String(e)));
    // parados em processamento há mais de TROCA_APOS_MIN minutos: troca (até MAX_TENTATIVAS por parcela)
    const presos = await prisma.boleto.findMany({ where: { lancamentoId: { not: null }, ...boletosDoInter(ctx), OR: [
      { situacao: "EM_PROCESSAMENTO", createdAt: { lt: new Date(Date.now() - TROCA_APOS_MIN * 60000) } },
      { situacao: { in: ["ERRO", "CANCELADO"] }, codigoSolicitacao: null, createdAt: { gte: new Date(Date.now() - 4 * 86400000) } },
    ] }, select: { lancamentoId: true }, take: 50 });
    await cuidarDosTravados([...new Set(presos.map((p) => p.lancamentoId!))], ctx).catch((e) => res.erros.push(e instanceof Error ? e.message : String(e)));

    // 3) parcelas novas que ficaram sem boleto (lançadas por outro caminho, ou o Inter estava fora do ar)
    if (ctx.ajustes.emitirBoletos) {
      const empresas = await empresasDoInter(ctx.interId);
      const ls = await prisma.lancamento.findMany({
        where: { tipo: "RECEBER", pagoEm: null, idLegado: null, formaPagamento: { boletoInter: true }, boletos: { every: { situacao: "FALHA_EMISSAO" } }, vencimento: { gte: diaSP() },
          OR: [{ empresaId: { in: empresas.ids } }, ...(empresas.semEmpresa ? [{ empresaId: null }] : [])],
          createdAt: { gte: ctx.ajustes.boletosDesde && ctx.ajustes.boletosDesde > somarDias(fim, -7) ? ctx.ajustes.boletosDesde : somarDias(fim, -7) } },
        select: { id: true, _count: { select: { boletos: true } } }, take: 100,
      });
      // sem boleto, ou só com "falha na emissão" do próprio Inter (registro fora do ar): tenta de novo, até 3 vezes
      for (const l of ls.filter((x) => x._count.boletos < 3)) { try { await emitirBoleto(l.id, { cliente: ctx.cliente }); res.emitidos++; } catch (e) { res.erros.push(e instanceof Error ? e.message : String(e)); } }
    }
  } catch (e) {
    res.erros.unshift(e instanceof BoletoError ? e.message : mensagemErro(e));
  }
  // os que nasceram resolvidos (recebimento já lançado) não contam
  res.avisos = await prisma.avisoBoleto.count({ where: { createdAt: { gte: inicio0 }, resolvidoEm: null } });
  const msg = `${res.baixados} pago(s) baixado(s), ${res.emitidos} emitido(s), ${res.cancelados} cancelado(s)${res.avisos ? `, ${res.avisos} pago(s) sem conta no sistema` : ""}${res.erros.length ? ` · Erro: ${res.erros[0]}` : ""}`;
  await prisma.integracaoInter.updateMany({ where: { id: ctx.interId }, data: { ultimaSincBoletosEm: new Date(), ultimaSincBoletosMsg: msg.slice(0, 500) } });
  return res;
}

/**
 * Busca retroativa (tela de avisos): todos os boletos pagos no Inter desde `desde` que não foram emitidos pelo MXERP
 * (ex.: os do Gestão Click). Cria o aviso que faltava (a consulta de hora em hora só olha os últimos dias, e ficou
 * parada de 24 a 28/11) e completa vencimento e empresa dos avisos antigos. Não baixa nada: a tela mostra a prévia.
 */
export async function buscarBoletosPagosDeFora(desde: Date, opts: { cliente?: ClienteInter; interId?: string | null } = {}) {
  const ctx = await contextoBoletos(opts.cliente, opts.interId);
  if (!ctx) throw new BoletoError("Esta empresa não tem o Inter configurado com a permissão de boletos");
  const fim = diaSP();
  let lidos = 0, novos = 0;
  for (let pagina = 0; ; pagina++) {
    const r = await chamar(ctx, "GET", API, { params: { dataInicial: iso(desde), dataFinal: iso(fim), filtrarDataPor: "SITUACAO", situacao: "RECEBIDO", "paginacao.paginaAtual": pagina, "paginacao.itensPorPagina": 1000 } });
    if (r.status !== 200) falha("não listou os boletos pagos", r);
    const j = JSON.parse(r.corpo) as { cobrancas?: DetalheInter[]; totalPaginas?: number; ultimaPagina?: boolean };
    const cobrancas = (j.cobrancas ?? []).filter((d) => d.cobranca?.situacao === "RECEBIDO" && d.cobranca.codigoSolicitacao);
    const css = cobrancas.map((d) => d.cobranca!.codigoSolicitacao!);
    const [nossos, avisos] = await Promise.all([
      prisma.boleto.findMany({ where: { codigoSolicitacao: { in: css } }, select: { codigoSolicitacao: true } }),
      prisma.avisoBoleto.findMany({ where: { codigoSolicitacao: { in: css } }, select: { codigoSolicitacao: true } }),
    ]);
    const ja = new Set([...nossos, ...avisos].map((x) => x.codigoSolicitacao));
    for (const d of cobrancas) {
      lidos++;
      if (nossos.some((b) => b.codigoSolicitacao === d.cobranca!.codigoSolicitacao)) continue;
      if (!ja.has(d.cobranca!.codigoSolicitacao!)) novos++;
      await registrarAviso("NAO_EMITIDO", d, { interId: ctx.interId, baixar: false });
    }
    if (j.ultimaPagina !== false && (j.totalPaginas ?? 1) <= pagina + 1) break;
  }
  return { lidos, novos };
}

/** Empresas cujas parcelas saem por esta integração (e se as contas sem empresa também). */
async function empresasDoInter(interId: string) {
  // sem nada na tela (configuração do .env): uma conta só, para tudo
  if (!(await prisma.integracaoInter.count())) return { ids: (await prisma.empresa.findMany({ select: { id: true } })).map((e) => e.id), semEmpresa: true };
  const ids: string[] = [];
  for (const e of await prisma.empresa.findMany({ select: { id: true } })) if ((await idInterDaEmpresa(e.id)) === interId) ids.push(e.id);
  return { ids, semEmpresa: (await idInterDaEmpresa(null)) === interId };
}

/** O servidor caiu entre registrar no Inter e gravar a resposta: procura pelo "seu número"; se não achar, marca erro. */
async function recuperarTravado(boletoId: string, seuNumero: string, criado: Date, ctx: Contexto) {
  const r = await chamar(ctx, "GET", API, { params: { dataInicial: iso(somarDias(diaSP(criado), -1)), dataFinal: iso(somarDias(diaSP(), 1)), filtrarDataPor: "EMISSAO", seuNumero, "paginacao.itensPorPagina": 10 } });
  if (r.status !== 200) falha("não consultou o boleto pendente", r);
  const achou = ((JSON.parse(r.corpo) as { cobrancas?: DetalheInter[] }).cobrancas ?? []).find((d) => d.cobranca?.seuNumero === seuNumero && d.cobranca?.codigoSolicitacao);
  if (!achou) return prisma.boleto.update({ where: { id: boletoId }, data: { situacao: "ERRO", erro: "O registro no Inter não foi concluído; emita de novo" } });
  await prisma.boleto.update({ where: { id: boletoId }, data: { codigoSolicitacao: achou.cobranca!.codigoSolicitacao } });
  return aplicarDetalhe(boletoId, achou, ctx);
}

/**
 * Aviso do Inter (webhook). O conteúdo não é confiável por si: para cada boleto nosso citado, a situação é
 * consultada de novo no Inter antes de baixar.
 */
export async function receberWebhook(itens: unknown, opts: { cliente?: ClienteInter; interId?: string | null } = {}) {
  const lista = (Array.isArray(itens) ? itens : [itens]) as { codigoSolicitacao?: string }[];
  const ctx = await contextoBoletos(opts.cliente, opts.interId);
  if (!ctx) return 0;
  let n = 0;
  for (const it of lista.slice(0, 200)) {
    const cs = it?.codigoSolicitacao ? String(it.codigoSolicitacao).slice(0, 100) : "";
    const b = cs ? await prisma.boleto.findUnique({ where: { codigoSolicitacao: cs } }) : null;
    if (!b) {
      // boleto que não é nosso: consulta no Inter e, se foi pago, avisa (nada é baixado)
      if (cs && /^[\w-]+$/.test(cs) && !(await prisma.avisoBoleto.findUnique({ where: { codigoSolicitacao: cs }, select: { id: true } }))) {
        const r = await chamar(ctx, "GET", `${API}/${cs}`).catch(() => null);
        if (r?.status === 200) {
          const d = JSON.parse(r.corpo) as DetalheInter;
          if (d.cobranca?.situacao === "RECEBIDO" && d.cobranca.codigoSolicitacao === cs) await registrarAviso("NAO_EMITIDO", d, { interId: ctx.interId, cliente: ctx.cliente });
        }
      }
      continue;
    }
    const atual = await atualizarBoleto(b.id, ctx);
    // aviso de um boleto que tinha sido trocado por estar travado: decide na hora se volta para a parcela
    if (!atual.lancamentoId && atual.lancamentoPendenteId) await cuidarDosTravados([atual.lancamentoPendenteId], ctx).catch(() => null);
    n++;
  }
  return n;
}

/** Cadastra no Inter o endereço do webhook de boletos (precisa ser https e público). */
export async function registrarWebhook(urlPublica: string, opts: { cliente?: ClienteInter; interId?: string | null } = {}) {
  const ctx = await contextoBoletos(opts.cliente, opts.interId);
  if (!ctx) throw new BoletoError("Integração com o Banco Inter sem a permissão de boletos");
  if (!/^https:\/\/[^/\s]+/i.test(urlPublica)) throw new BoletoError("O endereço público precisa começar com https://");
  const atual = await prisma.integracaoInter.findUnique({ where: { id: ctx.interId } });
  const token = atual?.webhookToken || randomBytes(24).toString("base64url");
  const url = `${urlPublica.replace(/\/+$/, "")}/api/inter/webhook/${token}`;
  const r = await chamar(ctx, "PUT", `${API}/webhook`, { json: { webhookUrl: url } });
  if (r.status !== 200 && r.status !== 204) falha("não cadastrou o webhook", r);
  await prisma.integracaoInter.updateMany({ where: { id: ctx.interId }, data: { urlPublica, webhookToken: token, webhookMsg: `Webhook cadastrado em ${new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}` } });
  return url;
}

/** Teste da permissão de boletos (para a tela de configuração). */
export async function testarCobranca(ctx: Contexto) {
  const hoje = diaSP();
  const r = await chamar(ctx, "GET", API, { params: { dataInicial: iso(somarDias(hoje, -1)), dataFinal: iso(hoje), "paginacao.itensPorPagina": 1 } });
  if (r.status !== 200) falha("não liberou os boletos", r);
}

/** Há integração com permissão de boletos? (sem abrir os segredos; para as telas) */
export async function boletosDisponiveis() {
  if (await prisma.integracaoInter.count()) {
    const id = await idInterAtual();
    const r = id ? await prisma.integracaoInter.findUnique({ where: { id }, select: { escopos: true } }) : null;
    return !!r && temCobranca(r.escopos);
  }
  return temCobranca(process.env.INTER_ESCOPOS) && !!process.env.INTER_CLIENT_ID;
}

/**
 * Endereço público do ERP para o link do boleto mandado ao cliente. Só existe se configurado na tela: o
 * endereço local (localhost / rede interna) não abre no celular do cliente, então sem ele a mensagem leva só a
 * linha digitável e o Pix copia e cola (e o PDF vai impresso ou anexado).
 */
export async function baseLinks() {
  const r = await prisma.integracaoInter.findFirst({ where: { urlPublica: { not: null } }, orderBy: { id: "asc" }, select: { urlPublica: true } });
  return r?.urlPublica?.replace(/\/+$/, "") || null;
}
