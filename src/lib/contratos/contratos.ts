import { Prisma, type Contrato, type PapelUsuario } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import { naLoja } from "@/lib/empresa/loja";
import { empresaDoDocumento } from "@/lib/empresa/atual";
import { diaSP, parseDia, somarDias } from "@/lib/datas";
import { chaveDoc, numeroEmUso, proximoDocLivre, subirSequencia } from "@/lib/sequencia";
import { nomeBoleto } from "@/lib/documentos/nomeArquivo";
import { ATIVOS, BoletoEmProcessamento, boletosDoDocumento, deveEmitir, pdfBoleto, contextoBoletos, baseLinks } from "@/lib/financeiro/boletos";
import { idInterDaEmpresa } from "@/lib/financeiro/inter";
import type { ClienteInter } from "@/lib/financeiro/inter";
import { emitirNfseVenda, type DependenciasNfse } from "@/lib/fiscal/emissao";
import { salvarPedido } from "@/lib/vendas/pedidos";
import { descontoLinha, subtotalServico, type DadosOrcamento } from "@/lib/orcamentos/tipos";
import { enviarEmail, preencher, type Transporte } from "@/lib/email/email";
import { enviarWhatsapp, numeroDaPessoa, numeroWhatsapp, type TransporteWhatsapp } from "@/lib/whatsapp/mxchat";
import { configContratos, situacaoVendaContrato } from "./config";
import { n, primeiroVencimento, referencia, totaisContrato, vencimentoSeguinte, type DadosContrato, type PeriodicidadeContrato } from "./tipos";
import { numeroDaNota } from "@/lib/fiscal/numeroNota";

/**
 * Contratos (serviços recorrentes): a cada vencimento, N dias antes, gera uma venda de serviços com o
 * financeiro lançado (e o boleto do Inter, se a forma for boleto), emite a NFS-e se pedido e manda o boleto e o
 * lembrete de pagamento por e-mail. Roda pelo agendador (/api/contratos/processar) e pelo botão "Processar agora".
 */

type Usuario = { id: string; nome: string; papel?: PapelUsuario };
export class ContratoError extends Error {}

const t = (s: string | undefined | null) => (s ?? "").trim() || null;
const D = (v: number) => new Prisma.Decimal(v.toFixed(2));
const dataBr = (d: Date) => d.toLocaleDateString("pt-BR", { timeZone: "UTC" });
const iso = (d: Date) => d.toISOString().slice(0, 10);
const brl = (v: number) => v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

// ───────────────────────── cadastro

export async function proximoNumeroContrato() {
  const [s, m] = await Promise.all([prisma.sequencia.findUnique({ where: { chave: await chaveDoc("CONTRATO") } }), prisma.contrato.aggregate({ _max: { numero: true } })]);
  return Math.max(s?.valor ?? 0, m._max.numero ?? 0) + 1;
}

/** O contrato já terminou? (data final ou número de cobranças) */
function terminou(c: Pick<Contrato, "termino" | "dataFim" | "totalCobrancas" | "cobrancasGeradas" | "proximoVencimento">) {
  if (c.termino === "DATA" && c.dataFim) return c.proximoVencimento > c.dataFim;
  if (c.termino === "VEZES" && c.totalCobrancas) return c.cobrancasGeradas >= c.totalCobrancas;
  return false;
}

export async function salvarContrato(d: DadosContrato, u: Usuario, id?: string) {
  if (!t(d.clienteId)) throw new ContratoError("Informe o cliente");
  if (!t(d.dataInicio)) throw new ContratoError("Informe a data do contrato");
  const servicos = d.servicos.filter((l) => l.servicoId);
  if (!servicos.length) throw new ContratoError("Adicione ao menos um serviço");
  for (const l of servicos) if (!(n(l.quantidade) > 0)) throw new ContratoError(`Informe a quantidade de ${l.nome || "todos os serviços"}`);
  const tot = totaisContrato({ ...d, servicos });
  if (!(tot.total > 0)) throw new ContratoError("O valor de cada cobrança precisa ser maior que zero");
  const dia = Math.trunc(n(d.diaVencimento));
  if (!(dia >= 1 && dia <= 31)) throw new ContratoError("O dia do vencimento vai de 1 a 31");
  const inicio = parseDia(d.dataInicio);
  const proximo = t(d.proximoVencimento) ? parseDia(d.proximoVencimento) : primeiroVencimento(inicio, dia);
  const antecedencia = Math.trunc(n(d.diasAntecedencia));
  if (antecedencia < 0 || antecedencia > 60) throw new ContratoError("Os dias de antecedência vão de 0 a 60");
  const diasLembrete = d.lembrete ? Math.trunc(n(d.diasLembrete)) : null;
  if (diasLembrete != null && (diasLembrete < 0 || diasLembrete > 60)) throw new ContratoError("Os dias do lembrete vão de 0 a 60");
  if (d.enviarBoleto && diasLembrete != null && diasLembrete >= antecedencia)
    throw new ContratoError("O lembrete precisa sair mais perto do vencimento que a cobrança (menos dias antes)");
  const dataFim = d.termino === "DATA" ? (t(d.dataFim) ? parseDia(d.dataFim) : null) : null;
  if (d.termino === "DATA" && !dataFim) throw new ContratoError("Informe até quando vai o contrato");
  const totalCobrancas = d.termino === "VEZES" ? Math.trunc(n(d.totalCobrancas)) : null;
  if (d.termino === "VEZES" && !(totalCobrancas! > 0)) throw new ContratoError("Informe quantas cobranças o contrato tem");
  const email = t(d.emailCobranca);
  if (email && email.split(/[;,]/).some((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e.trim()))) throw new ContratoError("E-mail de cobrança inválido");
  const canalEmail = d.canalEmail ?? true, canalWhatsapp = !!d.canalWhatsapp;
  if ((d.enviarBoleto || diasLembrete != null) && !canalEmail && !canalWhatsapp) throw new ContratoError("Escolha por onde a cobrança vai: e-mail, WhatsApp ou os dois");
  const zap = t(d.whatsappCobranca);
  if (zap && !numeroWhatsapp(zap)) throw new ContratoError("WhatsApp de cobrança inválido: use DDD + número");

  const dados = {
    clienteId: d.clienteId, vendedorId: t(d.vendedorId), situacao: d.situacao, canal: t(d.canal) ?? "Presencial", centroCusto: t(d.centroCusto),
    dataInicio: inicio, periodicidade: d.periodicidade, diaVencimento: dia, proximoVencimento: proximo,
    termino: d.termino, dataFim, totalCobrancas,
    totalServicos: D(tot.servicos), desconto: D(tot.desconto), descontoPercentual: d.descontoPct ? new Prisma.Decimal(n(d.desconto)) : null, total: D(tot.total),
    formaPagamentoId: t(d.formaPagamentoId), diasAntecedencia: antecedencia, enviarBoleto: d.enviarBoleto, diasLembrete, emitirNota: d.emitirNota,
    emailCobranca: email, observacoes: t(d.observacoes), observacaoInterna: t(d.observacaoInterna),
    canalEmail, canalWhatsapp, whatsappCobranca: zap ? numeroWhatsapp(zap) : null,
  };
  const linhas = (contratoId: string) => servicos.map((l, i) => ({
    contratoId, ordem: i, servicoId: l.servicoId, detalhes: t(l.detalhes), quantidade: new Prisma.Decimal(n(l.quantidade)), valorUnit: D(n(l.valorUnit)),
    desconto: D(descontoLinha(n(l.quantidade) * n(l.valorUnit), l.desconto, l.descontoPct)), subtotal: D(subtotalServico(l)),
  }));
  const numeroInformado = Math.trunc(n(d.numero));

  return prisma.$transaction(async (tx) => {
    if (id) {
      const atual = await tx.contrato.findUniqueOrThrow({ where: { id } });
      const numero = numeroInformado > 0 ? numeroInformado : atual.numero;
      if (numero !== atual.numero && (await numeroEmUso(tx.contrato, numero, atual.empresaId))) throw new ContratoError(`Já existe o contrato nº ${numero}`);
      await tx.contrato.update({ where: { id }, data: { ...dados, numero } });
      await tx.contratoServico.deleteMany({ where: { contratoId: id } });
      await tx.contratoServico.createMany({ data: linhas(id) });
      await tx.contratoHistorico.create({ data: { contratoId: id, descricao: atual.situacao !== d.situacao ? `Contrato alterado (situação: ${d.situacao.toLowerCase().replace("_", " ")})` : "Contrato alterado", usuarioNome: u.nome } });
      return tx.contrato.findUniqueOrThrow({ where: { id } });
    }
    let numero = numeroInformado;
    if (numero > 0) {
      if (await numeroEmUso(tx.contrato, numero)) throw new ContratoError(`Já existe o contrato nº ${numero}`);
      await subirSequencia(tx, await chaveDoc("CONTRATO"), numero);
    } else {
      numero = await proximoDocLivre(tx, tx.contrato, "CONTRATO");
    }
    const c = await tx.contrato.create({ data: { ...dados, numero, criadoPorId: u.id || null } });
    await tx.contratoServico.createMany({ data: linhas(c.id) });
    await tx.contratoHistorico.create({ data: { contratoId: c.id, descricao: "Contrato cadastrado no sistema", usuarioNome: u.nome } });
    return c;
  });
}

export async function alterarSituacaoContrato(id: string, situacao: Contrato["situacao"], u: Usuario) {
  await prisma.contrato.update({ where: { id }, data: { situacao, historico: { create: { descricao: `Situação alterada para ${situacao.toLowerCase().replace("_", " ")}`, usuarioNome: u.nome } } } });
}

/** Exclui só contrato sem cobranças geradas (os outros são cancelados, para manter o histórico). */
export async function excluirContrato(id: string) {
  const geradas = await prisma.contratoCobranca.count({ where: { contratoId: id, vendaId: { not: null } } });
  if (geradas) throw new ContratoError("O contrato já gerou vendas: mude a situação para Cancelado ou Finalizado em vez de excluir");
  await prisma.contrato.delete({ where: { id } });
}

// ───────────────────────── cobranças

/**
 * Abre as cobranças cujo dia de gerar (vencimento − antecedência) já chegou e avança o próximo vencimento.
 * Com `agora`, abre a próxima do contrato mesmo antes do prazo (botão "Gerar cobrança agora").
 */
async function abrirCobrancas(tx: Tx, contratoId: string, hoje: Date, agora = false) {
  await tx.$queryRaw`SELECT id FROM "Contrato" WHERE id = ${contratoId} FOR NO KEY UPDATE`;
  let c = await tx.contrato.findUniqueOrThrow({ where: { id: contratoId } });
  const abertas: string[] = [];
  for (let i = 0; i < 24; i++) {
    if (c.situacao !== "ATIVO") break;
    if (terminou(c)) { await tx.contrato.update({ where: { id: c.id }, data: { situacao: "FINALIZADO", historico: { create: { descricao: "Contrato finalizado: chegou ao fim do período" } } } }); break; }
    if (!(agora && i === 0) && somarDias(c.proximoVencimento, -c.diasAntecedencia) > hoje) break;
    const venc = c.proximoVencimento;
    const ja = await tx.contratoCobranca.findUnique({ where: { contratoId_vencimento: { contratoId: c.id, vencimento: venc } } });
    if (!ja) {
      const cob = await tx.contratoCobranca.create({ data: { contratoId: c.id, numero: c.cobrancasGeradas + 1, vencimento: venc, referencia: referencia(venc, c.periodicidade as PeriodicidadeContrato) } });
      abertas.push(cob.id);
    }
    c = await tx.contrato.update({
      where: { id: c.id },
      data: { proximoVencimento: vencimentoSeguinte(venc, c.periodicidade as PeriodicidadeContrato, c.diaVencimento), cobrancasGeradas: { increment: ja ? 0 : 1 } },
    });
  }
  if (c.situacao === "ATIVO" && terminou(c)) await tx.contrato.update({ where: { id: c.id }, data: { situacao: "FINALIZADO", historico: { create: { descricao: "Contrato finalizado: última cobrança gerada" } } } });
  return abertas;
}

type Deps = { hoje?: Date; cliente?: ClienteInter; transporte?: Transporte; transporteWhatsapp?: TransporteWhatsapp; nfse?: DependenciasNfse };

/** Gera a venda de serviços de uma cobrança aberta (ou que deu erro). Pega a cobrança antes, para dois processos não gerarem duas vendas. */
/** Gera a venda da cobrança na loja (CNPJ) do contrato, mesmo quando roda pelo agendador ou por outra loja. */
export async function gerarVendaDaCobranca(cobrancaId: string, deps: Deps = {}) {
  const cob = await prisma.contratoCobranca.findUnique({ where: { id: cobrancaId }, select: { contrato: { select: { empresaId: true } } } });
  return naLoja(cob?.contrato.empresaId ?? null, () => gerarVendaNaLoja(cobrancaId, deps));
}

async function gerarVendaNaLoja(cobrancaId: string, deps: Deps) {
  const pega = await prisma.contratoCobranca.updateMany({ where: { id: cobrancaId, vendaId: null, situacao: { in: ["PENDENTE", "ERRO"] } }, data: { situacao: "GERANDO", erro: null } });
  if (!pega.count) return null;
  const cob = await prisma.contratoCobranca.findUniqueOrThrow({
    where: { id: cobrancaId },
    include: { contrato: { include: { servicos: { orderBy: { ordem: "asc" }, include: { servico: { select: { nome: true, codigo: true } } } } } } },
  });
  const c = cob.contrato;
  try {
    const situacao = await situacaoVendaContrato();
    const hoje = deps.hoje ?? diaSP();
    const obs = [`Contrato nº ${c.numero} · ${cob.referencia} · vencimento ${dataBr(cob.vencimento)}`, c.observacoes].filter(Boolean).join("\n");
    const pct = c.descontoPercentual != null;
    const dados: DadosOrcamento = {
      tipo: "SERVICO", numero: "", clienteId: c.clienteId, clienteNome: "", data: iso(hoje), validade: "", vendedorId: c.vendedorId ?? "", prazoEntrega: "", aosCuidados: "",
      canal: c.canal, centroCusto: c.centroCusto ?? "", introducao: "", situacaoId: situacao.id, produtos: [],
      servicos: c.servicos.map((s) => ({ servicoId: s.servicoId, nome: s.servico.nome, codigo: s.servico.codigo, detalhes: s.detalhes ?? "", quantidade: String(Number(s.quantidade)), valorUnit: Number(s.valorUnit).toFixed(2), desconto: Number(s.desconto).toFixed(2), descontoPct: false })),
      transportadoraId: "", transportadoraNome: "", frete: "0", mostrarEntrega: false, enderecoEntregaId: "",
      desconto: pct ? String(Number(c.descontoPercentual)) : Number(c.desconto).toFixed(2), descontoPct: pct, exibirTotal: true,
      gerarCondicoes: true, condicao: "AVISTA", formaPagamentoId: c.formaPagamentoId ?? "", vencimento: iso(cob.vencimento), intervaloDias: "30", numParcelas: "1", primeiraParcela: iso(cob.vencimento),
      parcelas: [], observacoes: obs, observacaoInterna: c.observacaoInterna ?? "", camposExtras: {},
    };
    const v = await salvarPedido(dados, { id: c.criadoPorId ?? "", nome: `Contrato nº ${c.numero}` }, undefined, { permitirNegativo: true });
    await prisma.$transaction([
      prisma.contratoCobranca.update({ where: { id: cob.id }, data: { vendaId: v.id, situacao: "GERADA", erro: null } }),
      prisma.vendaHistorico.create({ data: { vendaId: v.id, descricao: `Venda gerada pelo contrato nº ${c.numero} (${cob.referencia})`, situacao: situacao.nome } }),
      prisma.contratoHistorico.create({ data: { contratoId: c.id, descricao: `Cobrança ${cob.referencia} gerada: venda nº ${v.numero}, R$ ${brl(Number(v.total))}, vencimento ${dataBr(cob.vencimento)}` } }),
    ]);
    await boletosDoDocumento({ origemTipo: "VENDA", origemId: v.id }, { cliente: deps.cliente });
    return v;
  } catch (e) {
    await prisma.contratoCobranca.update({ where: { id: cob.id }, data: { situacao: "ERRO", erro: msg(e) } });
    throw e;
  }
}

/** O agendador da VPS roda de hora em hora, das 8h às 20h (horário de Brasília). */
export const HORARIO_AGENDADOR = { de: 8, ate: 20 };
/** Quando o agendador passa de novo, em palavras (para "aguardando"). */
export function proximaRodada(agora = new Date()) {
  const h = Number(agora.toLocaleString("en-US", { timeZone: "America/Sao_Paulo", hour: "numeric", hourCycle: "h23" }));
  if (h >= HORARIO_AGENDADOR.de && h < HORARIO_AGENDADOR.ate) return "sai em até 1 hora";
  return h >= HORARIO_AGENDADOR.ate ? `sai amanhã a partir das ${HORARIO_AGENDADOR.de}h` : `sai a partir das ${HORARIO_AGENDADOR.de}h`;
}

/** A NFS-e automática só sai sozinha para cobranças com vencimento de até tantos dias atrás. */
export const JANELA_NOTA_DIAS = 30;

/** NFS-e automática da venda gerada (uma tentativa; se recusar, fica o aviso e o botão na venda). */
async function notaDaCobranca(cobrancaId: string, deps: Deps, usuarioNome?: string) {
  const cob = await prisma.contratoCobranca.findUniqueOrThrow({ where: { id: cobrancaId } });
  if (!cob.vendaId || cob.notaTentadaEm) return;
  await prisma.contratoCobranca.update({ where: { id: cob.id }, data: { notaTentadaEm: new Date() } });
  // NFS-e já emitida à mão na venda: só anota (não é erro)
  const ja = await prisma.notaFiscal.findFirst({ where: { origemTipo: "VENDA", origemId: cob.vendaId, modelo: "NFSE", status: "AUTORIZADA" } });
  const envio = { contratoId: cob.contratoId, cobrancaId: cob.id, referencia: cob.referencia, tipo: "NFSE" as const, usuarioNome };
  if (ja) {
    await prisma.contratoCobranca.update({ where: { id: cob.id }, data: { notaMsg: `NFS-e nº ${numeroDaNota(ja)} autorizada` } });
    await registrarEnvio({ ...envio, ok: true, mensagem: `NFS-e nº ${numeroDaNota(ja)} já emitida na venda` });
    return;
  }
  try {
    const nota = await emitirNfseVenda(cob.vendaId, deps.nfse);
    const m = nota.status === "AUTORIZADA" ? `NFS-e nº ${numeroDaNota(nota)} autorizada` : `NFS-e (DPS ${nota.numero}): ${nota.motivo ?? nota.status}`;
    await prisma.contratoCobranca.update({ where: { id: cob.id }, data: { notaMsg: m.slice(0, 500) } });
    await prisma.vendaHistorico.create({ data: { vendaId: cob.vendaId, descricao: m.slice(0, 500) } });
    await registrarEnvio({ ...envio, ok: nota.status === "AUTORIZADA", mensagem: m });
  } catch (e) {
    await prisma.contratoCobranca.update({ where: { id: cob.id }, data: { notaMsg: `NFS-e não emitida: ${msg(e)}` } });
    await registrarEnvio({ ...envio, ok: false, mensagem: `NFS-e não emitida: ${msg(e)}` });
  }
}

/** "Tentar de novo" da NFS-e que falhou (na loja do contrato). Devolve o resultado anotado na cobrança. */
export async function tentarNotaDeNovo(cobrancaId: string, deps: Deps = {}, usuarioNome?: string) {
  const cob = await prisma.contratoCobranca.findUniqueOrThrow({ where: { id: cobrancaId }, select: { vendaId: true, contrato: { select: { empresaId: true } } } });
  if (!cob.vendaId) throw new ContratoError("A cobrança ainda não gerou a venda");
  await prisma.contratoCobranca.update({ where: { id: cobrancaId }, data: { notaTentadaEm: null } });
  await naLoja(cob.contrato.empresaId ?? null, () => notaDaCobranca(cobrancaId, deps, usuarioNome));
  return (await prisma.contratoCobranca.findUniqueOrThrow({ where: { id: cobrancaId }, select: { notaMsg: true } })).notaMsg ?? "";
}

// ───────────────────────── histórico de envios

type Envio = { contratoId: string; cobrancaId: string; referencia: string; tipo: "BOLETO" | "LEMBRETE" | "NFSE"; canal?: Canal | null; para?: string | null; ok: boolean; mensagem?: string | null; usuarioNome?: string | null };
/** Anota a tentativa no histórico de envios. O mesmo erro seguido (o agendador tenta de hora em hora) não é repetido. */
export async function registrarEnvio(e: Envio) {
  const mensagem = e.mensagem?.slice(0, 500) ?? null;
  if (!e.ok) {
    const ultimo = await prisma.contratoEnvio.findFirst({ where: { cobrancaId: e.cobrancaId, tipo: e.tipo, canal: e.canal ?? null }, orderBy: { createdAt: "desc" } });
    if (ultimo && !ultimo.ok && ultimo.mensagem === mensagem) return;
  }
  await prisma.contratoEnvio.create({ data: { ...e, canal: e.canal ?? null, para: e.para?.slice(0, 200) ?? null, mensagem, automatico: !e.usuarioNome, usuarioNome: e.usuarioNome ?? null } });
}

// ───────────────────────── e-mails e WhatsApp

export type Canal = "EMAIL" | "WHATSAPP";
type CobrancaEnvio = { boletoEnviadoEm: Date | null; lembreteEnviadoEm: Date | null; boletoWhatsEm: Date | null; lembreteWhatsEm: Date | null };
type ContratoCanais = { canalEmail: boolean; canalWhatsapp: boolean };
const COLUNA: Record<"BOLETO" | "LEMBRETE", Record<Canal, keyof CobrancaEnvio>> = {
  BOLETO: { EMAIL: "boletoEnviadoEm", WHATSAPP: "boletoWhatsEm" },
  LEMBRETE: { EMAIL: "lembreteEnviadoEm", WHATSAPP: "lembreteWhatsEm" },
};
const canaisDo = (c: ContratoCanais): Canal[] => [...(c.canalEmail ? ["EMAIL" as const] : []), ...(c.canalWhatsapp ? ["WHATSAPP" as const] : [])];
/** Canais do contrato que ainda não mandaram a cobrança/lembrete. */
export const canaisPendentes = (cob: CobrancaEnvio, c: ContratoCanais, tipo: "BOLETO" | "LEMBRETE") => canaisDo(c).filter((k) => !cob[COLUNA[tipo][k]]);
/** Quando a cobrança/lembrete saiu pela primeira vez (em qualquer canal). */
const enviadoEm = (cob: CobrancaEnvio, tipo: "BOLETO" | "LEMBRETE") =>
  [cob[COLUNA[tipo].EMAIL], cob[COLUNA[tipo].WHATSAPP]].filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;

type ParcelaCobranca = Prisma.LancamentoGetPayload<{ include: { formaPagamento: true; boletos: true } }>;
/**
 * A cobrança só sai com o boleto pronto: linha digitável e PDF (vai em anexo). Regra do Luiz: o e-mail nunca sai
 * sem o boleto. Devolve "AGUARDANDO" enquanto o Inter registra (o agendador tenta de novo de hora em hora) e lança
 * o erro quando o boleto não tem como sair (forma que não é boleto do Inter, empresa sem Inter, boleto recusado),
 * para aparecer em Contratos → Com erro.
 */
async function boletoPronto(l: ParcelaCobranca, empresaContrato: string | null, deps: Deps) {
  // boleto que a conta já tem (emitido pela forma, à mão ou pelo agendador): é ele que vai, seja qual for a forma.
  // Conta já paga (só pelo "Reenviar"): o boleto que foi pago.
  const boleto = l.boletos.find((b) => ATIVOS.includes(b.situacao)) ?? (l.pagoEm ? l.boletos.find((b) => b.linhaDigitavel && b.codigoSolicitacao) : undefined);
  if (!boleto) {
    if (l.pagoEm) throw new ContratoError("A conta já está paga e não tem boleto para reenviar");
    const erro = l.boletos.find((b) => b.situacao === "ERRO");
    if (erro) throw new ContratoError(`Boleto não emitido: ${erro.erro ?? "erro no Inter"}`);
    const forma = l.formaPagamento?.nome ?? "sem forma de pagamento";
    if (!l.formaPagamento?.boletoInter)
      throw new ContratoError(`A cobrança não saiu: a conta não tem boleto e a forma de pagamento dela (${forma}) não gera boleto do Inter. Emita o boleto pela conta a receber ou marque a forma para gerar boleto do Inter (Financeiro → Formas de pagamento, com a empresa do contrato selecionada no topo) e clique em Enviar cobrança`);
    // o Inter da empresa da conta (o agendador roda fora de uma loja; antes pegava o Inter da empresa principal)
    const ctx = await contextoBoletos(deps.cliente, deps.cliente ? undefined : await idInterDaEmpresa(l.empresaId ?? empresaContrato));
    if (!ctx) throw new ContratoError("A cobrança não saiu: a empresa do contrato não tem o Banco Inter configurado com a permissão de boletos");
    if (!ctx.ajustes.emitirBoletos) throw new ContratoError("A cobrança não saiu: a emissão de boletos está desligada na configuração do Banco Inter desta empresa");
    if (!deveEmitir(l, ctx.ajustes)) throw new ContratoError("A cobrança não saiu: a conta não gera boleto sozinha (lançada antes de ligar os boletos do Inter). Emita o boleto pela conta a receber");
    // ainda não pediu ao Inter (ex.: o salvar da venda não esperou): pede agora, sem duplicar (só parcela sem boleto)
    await boletosDoDocumento({ lancamentoIds: [l.id] }, { cliente: deps.cliente, esperaMs: 0 }).catch(() => null);
    // o Inter costuma registrar na hora: se já saiu, manda neste mesmo clique/rodada
    const novo = await prisma.boleto.findFirst({ where: { lancamentoId: l.id, situacao: { in: ATIVOS } }, orderBy: { createdAt: "desc" } });
    if (!novo) {
      const falhou = await prisma.boleto.findFirst({ where: { lancamentoId: l.id, situacao: "ERRO" }, orderBy: { createdAt: "desc" } });
      if (falhou) throw new ContratoError(`Boleto não emitido: ${falhou.erro ?? "erro no Inter"}`);
      return "AGUARDANDO" as const;
    }
    return pdfPronto(novo, deps);
  }
  return pdfPronto(boleto, deps);
}

async function pdfPronto(boleto: Prisma.BoletoGetPayload<object>, deps: Deps) {
  if (!boleto.linhaDigitavel || !boleto.codigoSolicitacao) return "AGUARDANDO" as const;
  try {
    const pdf = { nome: `${(await nomeBoleto(boleto.id).catch(() => null)) ?? `Boleto ${boleto.seuNumero}`}.pdf`, conteudo: await pdfBoleto(boleto.id, deps.cliente ? await contextoBoletos(deps.cliente) : null), tipo: "application/pdf" };
    return { boleto, pdf };
  } catch (e) {
    if (e instanceof BoletoEmProcessamento) return "AGUARDANDO" as const;
    throw new ContratoError(`A cobrança não saiu: o PDF do boleto não veio do Inter (${msg(e)}). Tenta de novo na próxima rodada`);
  }
}

/**
 * Manda a cobrança (boleto) ou o lembrete pelos canais do contrato (e-mail e/ou WhatsApp pelo MXChat), só pelos que
 * ainda não mandaram (ou pelos `canais` pedidos, no "Reenviar"). Espera o boleto ficar pronto quando a forma é boleto
 * do Inter. Devolve "ENVIADO", "AGUARDANDO" (boleto em processamento), "PAGO" ou lança o erro (o canal que deu
 * certo fica marcado, para não repetir).
 */
export async function enviarCobranca(cobrancaId: string, tipo: "BOLETO" | "LEMBRETE", deps: Deps = {}, opts: { canais?: Canal[]; usuarioNome?: string } = {}) {
  const cob = await prisma.contratoCobranca.findUniqueOrThrow({ where: { id: cobrancaId }, include: { contrato: { include: { cliente: true } } } });
  if (!cob.vendaId) throw new ContratoError("A cobrança ainda não gerou a venda");
  const c = cob.contrato;
  const canais = opts.canais ?? canaisPendentes(cob, c, tipo);
  if (!canais.length) return "ENVIADO" as const;
  const lanc = await prisma.lancamento.findMany({ where: { origemTipo: "VENDA", origemId: cob.vendaId, tipo: "RECEBER" }, include: { formaPagamento: true, boletos: { orderBy: { createdAt: "desc" } } }, orderBy: { parcela: "asc" } });
  if (!lanc.length) throw new ContratoError("A venda gerada não tem contas a receber (confira a situação usada em Contratos → Configurações)");
  if (lanc.every((l) => l.pagoEm) && (tipo === "LEMBRETE" || !opts.canais)) return "PAGO" as const; // pago: não cobra de novo (o "Reenviar" ainda manda a cobrança)
  const l = lanc.find((x) => !x.pagoEm) ?? lanc[0];
  const pronto = await boletoPronto(l, c.empresaId, deps);
  if (pronto === "AGUARDANDO") return "AGUARDANDO" as const;
  const { boleto, pdf } = pronto;

  const cfg = await configContratos();
  const emp = await empresaDoDocumento(c.empresaId);
  const base = await baseLinks();
  const valores: Record<string, string> = {
    nome_cliente: c.cliente.nome, numero_contrato: String(c.numero), referencia: cob.referencia, valor: brl(Number(l.valor)), vencimento: dataBr(l.vencimento),
    linha_digitavel: boleto.linhaDigitavel ?? "-", pix_copia_cola: boleto.pixCopiaECola ?? "-",
    link_boleto: base ? `${base}/cobranca/boleto/${boleto.token}` : "-", nome_empresa: emp?.nomeFantasia || emp?.razaoSocial || "",
  };
  const nome = tipo === "BOLETO" ? "Cobrança" : "Lembrete de pagamento";
  const erros: string[] = [];
  for (const canal of canais) {
    let para: string | null = null;
    try {
      if (canal === "EMAIL") {
        const email = c.emailCobranca ?? c.cliente.email;
        para = email;
        if (!email) throw new ContratoError(`O cliente ${c.cliente.nome} não tem e-mail: preencha no cadastro ou no campo "E-mail de cobrança" do contrato`);
        const assunto = preencher(tipo === "BOLETO" ? cfg.assuntoBoleto : cfg.assuntoLembrete, valores);
        const texto = preencher(tipo === "BOLETO" ? cfg.textoBoleto : cfg.textoLembrete, valores);
        await enviarEmail({ para: email, assunto, texto, anexos: [pdf] }, { transporte: deps.transporte });
        para = email;
      } else {
        const numero = c.whatsappCobranca ?? numeroDaPessoa(c.cliente);
        para = numero ? `WhatsApp ${numero}` : null;
        if (!numero) throw new ContratoError(`O cliente ${c.cliente.nome} não tem celular: preencha no cadastro ou no campo "WhatsApp de cobrança" do contrato`);
        const texto = preencher(tipo === "BOLETO" ? cfg.whatsBoleto : cfg.whatsLembrete, valores);
        const m = await enviarWhatsapp({ numero, texto, arquivo: tipo === "BOLETO" ? pdf : undefined, entidade: "CONTRATO", entidadeId: c.id, pessoaId: c.clienteId, automatica: !opts.usuarioNome, usuarioNome: opts.usuarioNome }, { transporte: deps.transporteWhatsapp });
        para = `WhatsApp ${m.numero}`;
      }
      await prisma.$transaction([
        prisma.contratoCobranca.update({ where: { id: cob.id }, data: { [COLUNA[tipo][canal]]: new Date() } }),
        prisma.contratoHistorico.create({ data: { contratoId: c.id, descricao: `${nome} ${cob.referencia} enviado para ${para}`, usuarioNome: opts.usuarioNome ?? null } }),
      ]);
      await registrarEnvio({ contratoId: c.id, cobrancaId: cob.id, referencia: cob.referencia, tipo, canal, para, ok: true, usuarioNome: opts.usuarioNome });
    } catch (e) {
      await registrarEnvio({ contratoId: c.id, cobrancaId: cob.id, referencia: cob.referencia, tipo, canal, para, ok: false, mensagem: msg(e), usuarioNome: opts.usuarioNome });
      erros.push(canais.length > 1 ? `${canal === "EMAIL" ? "E-mail" : "WhatsApp"}: ${msg(e)}` : msg(e));
    }
  }
  if (erros.length) throw new ContratoError(erros.join(" | "));
  await prisma.contratoCobranca.update({ where: { id: cob.id }, data: { envioErro: null } });
  return "ENVIADO" as const;
}

/**
 * "Tentar de novo" do envio que falhou: manda a cobrança pelos canais do contrato que ainda não mandaram (não repete
 * o canal que deu certo). Paga, ou já enviada por todos os canais, o erro deixa de valer e é limpo.
 */
export async function tentarEnvioDeNovo(cobrancaId: string, usuarioNome?: string, deps: Deps = {}) {
  const s = await enviarCobranca(cobrancaId, "BOLETO", deps, { usuarioNome });
  if (s !== "AGUARDANDO") await prisma.contratoCobranca.update({ where: { id: cobrancaId }, data: { envioErro: null } });
  return s;
}

/** Nome antigo (só e-mail); hoje manda por todos os canais do contrato. */
export const enviarEmailCobranca = enviarCobranca;

// ───────────────────────── rotina

export type ResumoContratos = { abertas: number; vendas: number; notas: number; boletosEnviados: number; lembretes: number; erros: string[] };

export function textoResumo(r: ResumoContratos) {
  const partes = [
    r.vendas ? `${r.vendas} venda(s) gerada(s)` : "", r.boletosEnviados ? `${r.boletosEnviados} cobrança(s) enviada(s)` : "",
    r.lembretes ? `${r.lembretes} lembrete(s) enviado(s)` : "", r.notas ? `${r.notas} NFS-e tentada(s)` : "",
  ].filter(Boolean);
  return `${partes.length ? partes.join(", ") : "Nada a fazer agora"}.${r.erros.length ? ` Atenção: ${r.erros[0]}${r.erros.length > 1 ? ` (+${r.erros.length - 1})` : ""}` : ""}`;
}

/** Tudo que os contratos precisam fazer hoje. Pode rodar várias vezes ao dia: só faz o que falta. */
export async function processarContratos(deps: Deps = {}): Promise<ResumoContratos> {
  const hoje = deps.hoje ?? diaSP();
  const r: ResumoContratos = { abertas: 0, vendas: 0, notas: 0, boletosEnviados: 0, lembretes: 0, erros: [] };
  const erro = (onde: string, e: unknown) => r.erros.push(`${onde}: ${msg(e)}`);

  // cobrança que ficou "gerando" (processo interrompido): não repete sozinha, para não duplicar a venda
  await prisma.contratoCobranca.updateMany({
    where: { situacao: "GERANDO", vendaId: null, updatedAt: { lt: new Date(Date.now() - 15 * 60000) } },
    data: { situacao: "ERRO", erro: "A geração foi interrompida: confira se a venda foi criada antes de tentar de novo" },
  });

  // 1) abre as cobranças que chegaram no prazo
  const ativos = await prisma.contrato.findMany({ where: { situacao: "ATIVO" }, select: { id: true, numero: true } });
  for (const c of ativos) {
    try { r.abertas += (await prisma.$transaction((tx) => abrirCobrancas(tx, c.id, hoje))).length; } catch (e) { erro(`Contrato ${c.numero}`, e); }
  }

  // 2) gera as vendas das cobranças abertas (tenta de novo as que deram erro uma vez por dia)
  const pendentes = await prisma.contratoCobranca.findMany({
    where: { vendaId: null, OR: [{ situacao: "PENDENTE" }, { situacao: "ERRO", updatedAt: { lt: new Date(Date.now() - 20 * 3600000) } }] },
    include: { contrato: { select: { numero: true } } }, orderBy: { vencimento: "asc" },
  });
  for (const p of pendentes) {
    try { if (await gerarVendaDaCobranca(p.id, deps)) r.vendas++; } catch (e) { erro(`Contrato ${p.contrato.numero} (${p.referencia})`, e); }
  }

  // 3) NFS-e automática
  // na empresa (CNPJ) do contrato; só cobranças recentes: ligar a NFS-e automática num contrato antigo não emite nota
  // das cobranças de meses atrás (essas, se precisar, pelo botão "Emitir agora")
  const semNota = await prisma.contratoCobranca.findMany({
    where: { vendaId: { not: null }, notaTentadaEm: null, vencimento: { gte: somarDias(hoje, -JANELA_NOTA_DIAS) }, contrato: { emitirNota: true } },
    select: { id: true, contrato: { select: { empresaId: true } } },
  });
  for (const s of semNota) { await naLoja(s.contrato.empresaId ?? null, () => notaDaCobranca(s.id, deps)); r.notas++; }

  // 4) cobrança (boleto) e lembrete por e-mail/WhatsApp, no dia certo, só para o que não foi pago
  const abertas = await prisma.contratoCobranca.findMany({
    where: {
      vendaId: { not: null }, vencimento: { gte: somarDias(hoje, -5) }, contrato: { OR: [{ enviarBoleto: true }, { diasLembrete: { not: null } }] },
      OR: [{ boletoEnviadoEm: null }, { boletoWhatsEm: null }, { lembreteEnviadoEm: null }, { lembreteWhatsEm: null }],
    },
    include: { contrato: { select: { numero: true, enviarBoleto: true, diasLembrete: true, canalEmail: true, canalWhatsapp: true } } },
  });
  for (const a of abertas) {
    const onde = `Contrato ${a.contrato.numero} (${a.referencia})`;
    try {
      const faltaBoleto = a.contrato.enviarBoleto ? canaisPendentes(a, a.contrato, "BOLETO") : [];
      if (faltaBoleto.length) {
        const s = await enviarCobranca(a.id, "BOLETO", deps);
        if (s === "ENVIADO") r.boletosEnviados++;
        if (s === "AGUARDANDO") continue; // o lembrete espera o boleto
      }
      const dl = a.contrato.diasLembrete;
      if (dl != null && canaisPendentes(a, a.contrato, "LEMBRETE").length && somarDias(a.vencimento, -dl) <= hoje && a.vencimento >= hoje) {
        // a cobrança que só saiu já dentro do prazo do lembrete basta: não manda as duas mensagens coladas
        const recente = await prisma.contratoCobranca.findUniqueOrThrow({ where: { id: a.id } });
        const saiu = enviadoEm(recente, "BOLETO");
        if (saiu && diaSP(saiu) >= somarDias(a.vencimento, -dl)) continue;
        if ((await enviarCobranca(a.id, "LEMBRETE", deps)) === "ENVIADO") r.lembretes++;
      }
    } catch (e) {
      const m = msg(e);
      const antes = await prisma.contratoCobranca.findUnique({ where: { id: a.id }, select: { envioErro: true } });
      await prisma.contratoCobranca.update({ where: { id: a.id }, data: { envioErro: m } });
      if (antes?.envioErro !== m) erro(onde, e); // o mesmo erro não é repetido a cada hora
    }
  }
  return r;
}

/** Botão "Gerar cobrança agora": abre a próxima cobrança mesmo antes do prazo e processa. */
export async function gerarCobrancaAgora(contratoId: string, u: Usuario, deps: Deps = {}) {
  const c = await prisma.contrato.findUniqueOrThrow({ where: { id: contratoId } });
  if (c.situacao !== "ATIVO") throw new ContratoError("Só contratos ativos geram cobrança");
  const hoje = deps.hoje ?? diaSP();
  const abertas = await prisma.$transaction((tx) => abrirCobrancas(tx, contratoId, hoje, true));
  if (!abertas.length) throw new ContratoError("Nenhuma cobrança para gerar (o contrato chegou ao fim?)");
  await prisma.contratoHistorico.create({ data: { contratoId, descricao: "Cobrança gerada antes do prazo pelo botão \"Gerar cobrança agora\"", usuarioNome: u.nome } });
  return processarContratos({ ...deps, hoje });
}
