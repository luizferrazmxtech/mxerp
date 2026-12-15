import { nbsValida, tributacaoIbsCbs } from "./nbs";
import type { Prisma, Empresa, ModeloNota, OrigemDocumento, Pessoa, RegimeTributario } from "@prisma/client";
import { stRetidoDosProdutos } from "./st";
import { bloqueioAvulsoOs } from "@/lib/itens/avulso";
import { dividirDesconto } from "./desconto";
import { enviaIbsCbs, lerConfigNfse } from "./configNfse";
import { empresaDosServicos } from "@/lib/os/faturamento";
import { prisma } from "@/lib/db";
import { proximoNumero } from "@/lib/sequencia";
import { assinarXml } from "./assinatura";
import { certificadoDaEmpresa, conferirTls, NaoEnviadoError, type Certificado } from "./certificado";
import { codigoIbge, completarEndereco } from "@/lib/cadastros/municipio";
import { empresaDoDocumento } from "@/lib/empresa/atual";
import { codigoNumerico } from "./chave";
import { ehNovo, infAdProdVeiculo, veicProdDe } from "@/lib/veiculos/veiculos";
import { incluirInfNFeSupl, montarNfe, qrCodeNfce, type DadosNota, type Destinatario, type ItemNota, type PagamentoNota } from "./nfe";
import { ClienteSefaz, montarProc, type Transporte } from "./sefaz";
import { ClienteNfse, assinarDps, montarDps, type TransporteRest } from "./nfse";
import { numeroNfseDoXml } from "./numeroNota";

export class FiscalError extends Error {}

const CRT: Record<RegimeTributario, 1 | 2 | 3 | 4> = {
  SIMPLES_NACIONAL: 1,
  SIMPLES_EXCESSO_SUBLIMITE: 2,
  REGIME_NORMAL: 3,
  MEI: 4,
};

/**
 * Empresa emitente: a dona do documento (empresaId da venda/OS/nota) ou, sem ela, a loja atual.
 * Cada CNPJ tem seus dados, certificado, ambiente, séries e numeração.
 */
export async function empresa(empresaId?: string | null): Promise<Empresa> {
  let e = await empresaDoDocumento(empresaId);
  if (!e) throw new FiscalError("Cadastre os dados da empresa em Configurações › Empresas (lojas)");
  if (!e.codigoMunicipio && e.cidade && e.uf) {
    const c = await codigoIbge(e.cidade, e.uf);
    if (c) e = await prisma.empresa.update({ where: { id: e.id }, data: { codigoMunicipio: c } });
  }
  const faltando = [
    ["logradouro", e.logradouro], ["bairro", e.bairro], ["cidade", e.cidade],
    ["UF", e.uf], ["CEP", e.cep],
  ].filter(([, v]) => !v).map(([n]) => n);
  if (faltando.length) throw new FiscalError(`Complete os dados da empresa: ${faltando.join(", ")}`);
  return e;
}

function emitenteDe(e: Empresa): DadosNota["emitente"] {
  return {
    cnpj: e.cnpj, razaoSocial: e.razaoSocial, nomeFantasia: e.nomeFantasia, ie: e.inscricaoEstadual!, im: e.inscricaoMunicipal,
    cnae: e.cnae, crt: CRT[e.regimeTributario],
    endereco: {
      logradouro: e.logradouro!, numero: e.numero ?? "SN", complemento: e.complemento, bairro: e.bairro!, codigoMunicipio: e.codigoMunicipio!,
      municipio: e.cidade!, uf: e.uf!, cep: e.cep!, telefone: e.telefone,
    },
  };
}

async function destinatarioDe(p: Pessoa | null, obrigatorio: boolean): Promise<Destinatario | null> {
  if (p?.tipoPessoa === "ESTRANGEIRO") throw new FiscalError("Nota para cliente estrangeiro (exportação) ainda não é emitida pelo sistema");
  if (!p || !p.documento) {
    if (obrigatorio) throw new FiscalError("NF-e exige cliente com CPF/CNPJ");
    return null;
  }
  // código IBGE (e o que mais faltar) descoberto pela cidade/UF ou pelo CEP e gravado no cadastro;
  // na NFC-e o endereço é opcional: só entra se estiver completo
  if (obrigatorio) p = await completarEndereco(p);
  const completo = p.logradouro && p.bairro && p.codigoMunicipio && p.cidade && p.uf && p.cep;
  if (obrigatorio && !completo) {
    const falta = [
      ["rua", p.logradouro], ["bairro", p.bairro], ["cidade", p.cidade], ["UF", p.uf], ["CEP", p.cep],
    ].filter(([, v]) => !v).map(([n]) => n);
    throw new FiscalError(falta.length
      ? `Para a NF-e, complete no cadastro do cliente ${p.nome}: ${falta.join(", ")}`
      : `Não encontrei a cidade "${p.cidade}/${p.uf}" do cliente ${p.nome} na lista do IBGE: confira o nome da cidade no cadastro`);
  }
  return {
    documento: p.documento!,
    nome: p.nome,
    ie: p.inscricaoEstadual,
    indIEDest: p.contribuinteIcms === "CONTRIBUINTE" ? 1 : p.contribuinteIcms === "ISENTO" ? 2 : 9,
    email: p.email,
    endereco: completo
      ? { logradouro: p.logradouro!, numero: p.numero ?? "SN", complemento: p.complemento, bairro: p.bairro!, codigoMunicipio: p.codigoMunicipio!, municipio: p.cidade!, uf: p.uf!, cep: p.cep!, telefone: p.telefone }
      : null,
  };
}

type ItemOrigem = {
  quantidade: unknown; valorUnit: unknown; desconto: unknown;
  /** item avulso: descrição digitada (sem cadastro de produto) */
  descricao?: string | null;
  produto: { id?: string; codigo: string; gtin: string | null; nome: string; ncm: string | null; cest: string | null; unidade: string; origem: number; cfopInterno: string | null; cfopExterno: string | null; csosn: string | null; cstIcms: string | null; aliquotaIcms: unknown; cstPis: string | null; cstCofins: string | null;
    reducaoBcIcms?: unknown; produtoEspecifico?: string | null; pesoLiquido?: unknown; pesoBruto?: unknown };
};

function itensDe(itens: ItemOrigem[], interestadual: boolean): ItemNota[] {
  const avulsos = itens.filter((i) => i.descricao);
  if (avulsos.length) throw new FiscalError(`Item avulso não tem NCM nem dados fiscais (${avulsos.map((i) => i.descricao).join(", ")}): troque por um produto cadastrado para emitir a nota`);
  const semNcm = itens.filter((i) => !i.produto.ncm || i.produto.ncm.replace(/\D/g, "").length !== 8);
  if (semNcm.length) throw new FiscalError(`Produtos sem NCM válido: ${semNcm.map((i) => `${i.produto.codigo} (${i.produto.nome})`).join(", ")}`);
  return itens.map((i) => ({
    codigo: i.produto.codigo, gtin: i.produto.gtin, descricao: i.produto.nome, ncm: i.produto.ncm!, cest: i.produto.cest,
    cfop: (interestadual ? i.produto.cfopExterno ?? "6102" : i.produto.cfopInterno ?? "5102"),
    unidade: i.produto.unidade, quantidade: Number(i.quantidade), valorUnit: Number(i.valorUnit), desconto: Number(i.desconto ?? 0),
    origem: i.produto.origem, csosn: i.produto.csosn, cstIcms: i.produto.cstIcms,
    aliquotaIcms: i.produto.aliquotaIcms == null ? null : Number(i.produto.aliquotaIcms),
    cstPis: i.produto.cstPis, cstCofins: i.produto.cstCofins,
    reducaoBcIcms: i.produto.reducaoBcIcms == null ? null : Number(i.produto.reducaoBcIcms),
  }));
}

/**
 * Loja de veículos: veículo 0 km leva o grupo veicProd (só NF-e); usado/seminovo sai como mercadoria
 * com placa, chassi e RENAVAM nas informações do item.
 */
async function dadosDosVeiculos(origem: ItemOrigem[], itens: ItemNota[], nfce: boolean) {
  const ids = [...new Set(origem.map((o) => o.produto.id).filter((x): x is string => !!x))];
  if (!ids.length) return;
  const veiculos = new Map((await prisma.veiculo.findMany({ where: { produtoId: { in: ids } } })).map((v) => [v.produtoId, v]));
  if (!veiculos.size) return;
  origem.forEach((o, k) => {
    const v = o.produto.id ? veiculos.get(o.produto.id) : undefined;
    if (!v) return;
    if (ehNovo(v, o.produto.produtoEspecifico)) {
      if (nfce) throw new FiscalError(`O veículo ${o.produto.nome} é 0 km: veículo novo só sai em NF-e (modelo 55), não em NFC-e`);
      itens[k].veicProd = veicProdDe(v, o.produto);
    } else {
      itens[k].infAdProd = infAdProdVeiculo(v);
    }
  });
}

export type Dependencias = { cert?: Certificado; transporte?: Transporte; agora?: Date };

export { dividirDesconto };

/** Numeração: um contador por CNPJ, modelo, série e ambiente. */
export const chaveSeq = (cnpj: string, modelo: 55 | 65, serie: number, amb: 1 | 2) => `NF-${cnpj}-${modelo}-${serie}-${amb === 1 ? "P" : "H"}`;
/** Numeração da DPS (NFS-e): por CNPJ, série e ambiente. */
export const chaveDps = (cnpj: string, serie: number, amb: 1 | 2) => `DPS-${cnpj}-${serie}-${amb === 1 ? "P" : "H"}`;

async function emitir(args: {
  modelo: 55 | 65;
  origemTipo: OrigemDocumento;
  origemId: string;
  empresaId?: string | null;
  cliente: Pessoa | null;
  itens: ItemOrigem[];
  pagamentos: PagamentoNota[];
  desconto?: number;
  infCpl?: string;
  /** NF-e de uma etapa da OS (faturamento por etapas); nulo = a nota da conclusão */
  osEtapa?: number | null;
  deps: Dependencias;
}) {
  const e = await empresa(args.empresaId);
  const amb: 1 | 2 = e.ambienteFiscal === "PRODUCAO" ? 1 : 2;
  const nfce = args.modelo === 65;
  if (!e.inscricaoEstadual || !/^\d+$/.test(e.inscricaoEstadual))
    throw new FiscalError(`A empresa ${e.nomeFantasia || e.razaoSocial} não tem inscrição estadual: NF-e e NFC-e só saem por CNPJ com IE (configure em Configurações › Empresas)`);
  if (nfce && (!e.cscId || !e.cscToken)) throw new FiscalError("Configure o CSC da NFC-e (ID e código) em Configurações › Empresas");
  const jaAutorizada = await prisma.notaFiscal.findFirst({
    where: { origemTipo: args.origemTipo, origemId: args.origemId, status: "AUTORIZADA", modelo: nfce ? "NFCE" : "NFE", ...(args.origemTipo === "OS" ? { osEtapa: args.osEtapa ?? null } : {}) },
  });
  if (jaAutorizada) throw new FiscalError(`Já existe nota autorizada para este documento (nº ${jaAutorizada.numero})`);
  // nota enviada sem resposta da SEFAZ: pode ter sido autorizada. Emitir outra com outro número duplicaria a venda.
  const pendente = await prisma.notaFiscal.findFirst({
    where: { origemTipo: args.origemTipo, origemId: args.origemId, status: "ENVIADA", modelo: nfce ? "NFCE" : "NFE", ...(args.origemTipo === "OS" ? { osEtapa: args.osEtapa ?? null } : {}) },
  });
  if (pendente) throw new FiscalError(`A nota nº ${pendente.numero} foi enviada e a SEFAZ não respondeu: abra a nota e clique em "Consultar na SEFAZ" antes de emitir outra`);

  const cert = args.deps.cert ?? certificadoDaEmpresa(e);
  const dest = await destinatarioDe(args.cliente, !nfce);
  const interestadual = !!dest?.endereco && dest.endereco.uf !== e.uf;
  const itens = itensDe(args.itens, interestadual);
  try { await dadosDosVeiculos(args.itens, itens, nfce); } catch (err) { throw err instanceof FiscalError ? err : new FiscalError(err instanceof Error ? err.message : String(err)); }
  // CSOSN 500 / CST 60: a SEFAZ exige o ST retido na entrada (rejeição 938); vem da última nota de compra do produto
  const comSt = args.itens.map((o, k) => ({ id: o.produto.id, item: itens[k] })).filter((x) => x.id && (x.item.csosn === "500" || x.item.cstIcms === "60"));
  if (comSt.length) {
    const retidos = await stRetidoDosProdutos([...new Set(comSt.map((x) => x.id!))], args.empresaId ?? e.id);
    for (const { id, item } of comSt) {
      const u = retidos.get(id!);
      item.stRetido = u ? {
        vBCSTRet: u.vBCSTRet * item.quantidade, pST: u.pST, vICMSSubstituto: u.vICMSSubstituto * item.quantidade, vICMSSTRet: u.vICMSSTRet * item.quantidade,
        ...(u.vFCPSTRet ? { vBCFCPSTRet: u.vBCFCPSTRet * item.quantidade, pFCPSTRet: u.pFCPSTRet, vFCPSTRet: u.vFCPSTRet * item.quantidade } : {}),
      } : null;
    }
  }
  // desconto geral do documento rateado proporcionalmente; centavos que sobram vão no maior item
  if (args.desconto && args.desconto > 0) {
    const liquido = (i: ItemNota) => i.quantidade * i.valorUnit - (i.desconto ?? 0);
    const base = itens.reduce((s, i) => s + liquido(i), 0);
    let distribuido = 0;
    for (const i of itens) {
      const parte = Math.floor(((liquido(i) / base) * args.desconto) * 100) / 100;
      i.desconto = Math.round(((i.desconto ?? 0) + parte) * 100) / 100;
      distribuido += parte;
    }
    const maior = itens.reduce((a, b) => (liquido(b) > liquido(a) ? b : a));
    maior.desconto = Math.round(((maior.desconto ?? 0) + args.desconto - distribuido) * 100) / 100;
  }

  const serie = nfce ? e.serieNfce : e.serieNfe;
  const modeloEnum: ModeloNota = nfce ? "NFCE" : "NFE";
  const agora = args.deps.agora ?? new Date();

  conferirTls(cert); // certificado que não abre a conexão: avisa antes de gastar um número
  let enviou = false;
  const chave = chaveSeq(e.cnpj, args.modelo, serie, amb);
  // reserva o número numa transação própria. Número de nota rejeitada (não registrada na SEFAZ) é reaproveitado
  // antes de pegar um novo, para a série não ficar com buraco que teria de ser inutilizado.
  const nota = await prisma.$transaction(async (tx) => {
    const dados = { empresaId: e.id, cnae: e.cnae, modelo: modeloEnum, serie, ambiente: amb === 1 ? "PRODUCAO" as const : "HOMOLOGACAO" as const, origemTipo: args.origemTipo, origemId: args.origemId, osEtapa: args.osEtapa ?? null, valorTotal: 0 };
    const reaproveitada = await reaproveitarRejeitada(tx, dados);
    if (reaproveitada) return reaproveitada;
    const numero = await proximoNumero(tx, chave);
    return tx.notaFiscal.create({ data: { ...dados, numero } });
  });

  try {
    const montada = montarNfe({
      modelo: args.modelo, serie, numero: nota.numero, cNF: codigoNumerico(nota.numero), emissao: agora, tpAmb: amb,
      naturezaOperacao: "Venda de mercadoria", consumidorFinal: !dest || dest.indIEDest === 9, presenca: 1,
      emitente: emitenteDe(e), destinatario: dest, itens, pagamentos: args.pagamentos,
      infCpl: [args.infCpl, e.infCplNfe].filter(Boolean).join(" | ") || undefined,
    });
    let xml = montada.xml;
    if (nfce) xml = incluirInfNFeSupl(xml, qrCodeNfce(montada.chave, amb, e.cscId!, e.cscToken!), amb);
    const assinada = assinarXml(xml, cert, { tag: "infNFe", pai: "NFe" });
    await prisma.notaFiscal.update({ where: { id: nota.id }, data: { chave: montada.chave, status: "ASSINADA", xml: assinada, valorTotal: montada.totais.vNF } });

    const cli = new ClienteSefaz(cert, e.uf!, amb, args.deps.transporte);
    enviou = true;
    const r = await cli.autorizar(assinada, args.modelo, nota.numero);
    const motivo = `${r.cStat} - ${r.xMotivo}`;
    // sem protocolo (lote recebido/em processamento): o resultado sai depois, pela consulta
    if (!r.protXml && !r.autorizada && ["103", "105"].includes(r.cStat))
      return prisma.notaFiscal.update({ where: { id: nota.id }, data: { status: "ENVIADA", motivo: `${motivo}. Consulte a nota na SEFAZ em instantes.` } });
    if (r.autorizada && r.protXml) {
      return prisma.notaFiscal.update({
        where: { id: nota.id },
        data: { status: "AUTORIZADA", xml: montarProc(assinada, r.protXml), protocolo: r.protocolo, motivo, emitidaEm: agora },
      });
    }
    // 110/301/302: uso denegado
    const denegada = ["110", "301", "302", "303"].includes(r.cStat);
    return prisma.notaFiscal.update({ where: { id: nota.id }, data: { status: denegada ? "DENEGADA" : "REJEITADA", motivo } });
  } catch (err) {
    // erro depois de mandar (tempo esgotado, conexão caiu): a SEFAZ pode ter autorizado; fica "enviada" até a consulta
    const m = (err as Error).message.slice(0, 400);
    // nada chegou à SEFAZ (erro ao montar, assinar ou conectar): o número volta para ser usado de novo
    if (!enviou || err instanceof NaoEnviadoError) await liberarNumero(nota.id, chave, nota.numero, m);
    else await prisma.notaFiscal.update({ where: { id: nota.id }, data: { status: "ENVIADA", motivo: `Sem resposta da SEFAZ: ${m}. Consulte a nota antes de emitir de novo.` } });
    throw err;
  }
}

/**
 * Rejeições em que o número ficou registrado na SEFAZ e não pode ir em outra nota: duplicidade (204, 539),
 * número inutilizado (206, 563) e denegada (205, 301, 302, 303, 110 — essas já ficam DENEGADA).
 */
export const NUMERO_USADO_NA_SEFAZ = /^\s*(110|204|205|206|301|302|303|539|563)\b/;

type DadosNovaNota = { empresaId: string; cnae: string | null; modelo: ModeloNota; serie: number; ambiente: "PRODUCAO" | "HOMOLOGACAO"; origemTipo: OrigemDocumento; origemId: string; osEtapa: number | null; valorTotal: number };

/**
 * Nota rejeitada não é registrada na SEFAZ: o número continua livre. Antes de pegar um número novo, a emissão usa o
 * de uma rejeitada da mesma série (primeiro a do próprio documento, depois a de menor número), que volta a rascunho
 * já ligada ao documento atual. Assim a série não fica com buraco que teria de ser inutilizado.
 */
async function reaproveitarRejeitada(tx: Prisma.TransactionClient, d: DadosNovaNota) {
  const candidatas = await tx.notaFiscal.findMany({
    // notas trazidas do Gestão Click ficam de fora: o número pode ter sido inutilizado lá
    where: { empresaId: d.empresaId, modelo: d.modelo, serie: d.serie, ambiente: d.ambiente, status: "REJEITADA", idLegado: null },
    select: { id: true, numero: true, motivo: true, origemTipo: true, origemId: true },
    orderBy: { numero: "asc" },
  });
  const livres = candidatas.filter((c) => !NUMERO_USADO_NA_SEFAZ.test(c.motivo ?? ""));
  const ordem = [...livres.filter((c) => c.origemTipo === d.origemTipo && c.origemId === d.origemId), ...livres.filter((c) => !(c.origemTipo === d.origemTipo && c.origemId === d.origemId))];
  for (const c of ordem) {
    // número que já entrou numa inutilização homologada não volta
    const inut = await tx.inutilizacaoNumeracao.findFirst({ where: { empresaId: d.empresaId, modelo: d.modelo, serie: d.serie, ambiente: d.ambiente, status: "HOMOLOGADA", numeroInicial: { lte: c.numero }, numeroFinal: { gte: c.numero } } });
    if (inut) continue;
    // só pega se ainda estiver rejeitada (outra emissão ao mesmo tempo pode ter pegado o número)
    const r = await tx.notaFiscal.updateMany({
      where: { id: c.id, status: "REJEITADA" },
      data: { ...d, status: "RASCUNHO", chave: null, xml: null, protocolo: null, motivo: null, emitidaEm: null, consultadaEm: null, destinatarioNome: null },
    });
    if (r.count) return tx.notaFiscal.findUniqueOrThrow({ where: { id: c.id } });
  }
  return null;
}

/**
 * A nota não chegou a ser enviada: apaga o rascunho e, se o número ainda é o último da série, devolve o número
 * ao contador (a próxima nota usa o mesmo). Se outra nota já pegou o seguinte, fica registrada como rejeitada
 * (e o número aparece em Inutilizar numeração).
 */
async function liberarNumero(notaId: string, chave: string, numero: number, motivo: string) {
  await prisma.$transaction(async (tx) => {
    const volta = await tx.sequencia.updateMany({ where: { chave, valor: numero }, data: { valor: numero - 1 } });
    if (volta.count) await tx.notaFiscal.delete({ where: { id: notaId } });
    else await tx.notaFiscal.update({ where: { id: notaId }, data: { status: "REJEITADA", motivo: `Não enviada: ${motivo}` } });
  });
}

/** Consulta na SEFAZ uma nota que ficou sem resposta e grava o resultado (autorizada ou rejeitada). */
export async function consultarNota(notaId: string, deps: Dependencias = {}) {
  const n = await prisma.notaFiscal.findUniqueOrThrow({ where: { id: notaId } });
  if (n.modelo === "NFSE") throw new FiscalError("A consulta é só para NF-e e NFC-e");
  if (!n.chave || !n.xml) throw new FiscalError("A nota não chegou a ser assinada: não há o que consultar");
  if (n.status === "CANCELADA") return n;
  const e = await empresa(n.empresaId);
  const amb: 1 | 2 = n.ambiente === "PRODUCAO" ? 1 : 2;
  const r = await new ClienteSefaz(deps.cert ?? certificadoDaEmpresa(e), e.uf!, amb, deps.transporte).consultar(n.chave, n.modelo === "NFCE" ? 65 : 55);
  const motivo = `${r.cStat} - ${r.xMotivo}`;
  if (r.cancelada) return prisma.notaFiscal.update({ where: { id: n.id }, data: { status: "CANCELADA", motivo, consultadaEm: new Date() } });
  // já autorizada aqui: só confirma (o XML de distribuição já está guardado)
  if (n.status === "AUTORIZADA") return prisma.notaFiscal.update({ where: { id: n.id }, data: { motivo, consultadaEm: new Date() } });
  if (r.autorizada && r.protXml)
    return prisma.notaFiscal.update({ where: { id: n.id }, data: { status: "AUTORIZADA", xml: montarProc(n.xml, r.protXml), protocolo: r.protocolo, motivo, emitidaEm: n.emitidaEm ?? new Date(), consultadaEm: new Date() } });
  const temProt = !!r.protXml; // protocolo de rejeição da própria nota
  if (r.naoConsta || temProt)
    return prisma.notaFiscal.update({ where: { id: n.id }, data: { status: "REJEITADA", motivo, consultadaEm: new Date() } });
  return prisma.notaFiscal.update({ where: { id: n.id }, data: { motivo: `${motivo}. Ainda em processamento: consulte de novo em instantes.`, consultadaEm: new Date() } });
}

/** NFC-e (modelo 65) ou NF-e (55) de uma venda concluída. */
export async function emitirNotaVenda(vendaId: string, modelo: 55 | 65, deps: Dependencias = {}) {
  const v = await prisma.venda.findUniqueOrThrow({
    where: { id: vendaId },
    include: { cliente: true, itens: { include: { produto: true } }, servicos: { select: { subtotal: true } }, pagamentos: { include: { formaPagamento: true } }, parcelas: { include: { formaPagamento: true } } },
  });
  if (v.situacao !== "CONCLUIDA") throw new FiscalError("Conclua a venda antes de emitir a nota");
  if (!v.itens.length) throw new FiscalError("Venda sem produtos");
  // PDV guarda os pagamentos; o pedido guarda as parcelas. Na NF-e entram só os produtos.
  const brutoProd = v.itens.reduce((s, i) => s + Number(i.subtotal), 0);
  const desc = dividirDesconto(brutoProd, v.servicos.reduce((s, i) => s + Number(i.subtotal), 0), Number(v.desconto)).produtos;
  const vProd = brutoProd - desc;
  const pagamentos = v.pagamentos.length
    ? v.pagamentos.map((p) => ({ tPag: p.formaPagamento.tPag, valor: Number(p.valor), descricao: p.formaPagamento.nome }))
    : [{ tPag: v.parcelas[0]?.formaPagamento?.tPag ?? "99", valor: Math.round(vProd * 100) / 100, descricao: v.parcelas[0]?.formaPagamento?.nome ?? "A combinar" }];
  return emitir({
    modelo, origemTipo: "VENDA", origemId: v.id, empresaId: v.empresaId, cliente: v.cliente, itens: v.itens, pagamentos,
    desconto: desc, infCpl: `Venda ${v.numero}`, deps,
  });
}

/**
 * Itens de uma parte da OS no faturamento por etapas: os da etapa `etapa` (já faturada) ou, sem etapa, os da
 * conclusão (sem etapa ou de etapa ainda não faturada), com a parte do desconto e a empresa dos serviços dela.
 */
async function parteDaOs<P extends { subtotal: Prisma.Decimal; etapa: number | null }, S extends { subtotal: Prisma.Decimal; etapa: number | null }>(
  os: { id: string; numero: number; desconto: Prisma.Decimal; empresaId: string | null; empresaServicosId: string | null; produtos: P[]; servicos: S[] }, etapa?: number | null) {
  const faturadas = await prisma.osEtapa.findMany({ where: { osId: os.id } });
  if (etapa != null) {
    const e = faturadas.find((x) => x.numero === etapa);
    if (!e) throw new FiscalError(`Fature a etapa ${etapa} antes de emitir a nota dela`);
    return {
      produtos: os.produtos.filter((i) => i.etapa === etapa), servicos: os.servicos.filter((i) => i.etapa === etapa), desconto: Number(e.desconto),
      empresaServicos: e.empresaServicosId ?? os.empresaId, referencia: `OS ${os.numero} - etapa ${etapa}${e.nome ? ` (${e.nome})` : ""}`, competencia: e.faturadaEm,
    };
  }
  const nums = new Set(faturadas.map((x) => x.numero));
  const resta = (i: { etapa: number | null }) => i.etapa == null || !nums.has(i.etapa);
  return {
    produtos: os.produtos.filter(resta), servicos: os.servicos.filter(resta), desconto: Math.max(0, Number(os.desconto) - faturadas.reduce((s, x) => s + Number(x.desconto), 0)),
    empresaServicos: empresaDosServicos(os) ?? os.empresaId, referencia: faturadas.length ? `OS ${os.numero} - conclusão` : `OS ${os.numero}`, competencia: null as Date | null,
  };
}

/** NF-e das peças de uma OS faturada/concluída (os serviços vão na NFS-e). Com `etapa`, só as peças da etapa faturada. */
export async function emitirNotaOs(osId: string, deps: Dependencias = {}, etapa?: number | null) {
  const os = await prisma.ordemServico.findUniqueOrThrow({
    where: { id: osId },
    include: { cliente: true, produtos: { include: { produto: true } }, servicos: { select: { subtotal: true, etapa: true } } },
  });
  if (etapa == null && !["CONCLUIDA", "FATURADA"].includes(os.situacao)) throw new FiscalError("Conclua ou fature a OS antes de emitir a nota");
  const parte = await parteDaOs(os, etapa);
  const avulso = await bloqueioAvulsoOs(prisma, osId, "emitir a nota");
  if (avulso && parte.produtos.some((p) => p.descricao)) throw new FiscalError(avulso);
  if (!parte.produtos.length) throw new FiscalError(etapa != null ? `A etapa ${etapa} não tem peças: emita só a NFS-e dos serviços` : "OS sem peças: emita só a NFS-e dos serviços");
  // serviços por outra empresa: a forma de pagamento da nota é a da conta das peças (a da empresa da OS)
  const servicosFora = parte.empresaServicos !== os.empresaId ? parte.empresaServicos : null;
  const lanc = await prisma.lancamento.findFirst({ where: { origemTipo: "OS", origemId: osId, osEtapa: etapa ?? null, ...(servicosFora ? { NOT: { empresaId: servicosFora } } : {}) }, include: { formaPagamento: true } });
  const brutoProd = parte.produtos.reduce((s, i) => s + Number(i.subtotal), 0);
  const desc = dividirDesconto(brutoProd, parte.servicos.reduce((s, i) => s + Number(i.subtotal), 0), parte.desconto).produtos;
  const vNF = brutoProd - desc;
  return emitir({
    modelo: 55, origemTipo: "OS", origemId: os.id, empresaId: os.empresaId, cliente: os.cliente, itens: parte.produtos, osEtapa: etapa ?? null,
    pagamentos: [{ tPag: lanc?.formaPagamento?.tPag ?? "99", valor: Math.round(vNF * 100) / 100, descricao: lanc?.formaPagamento?.nome ?? "A combinar" }],
    desconto: desc, infCpl: parte.referencia, deps,
  });
}

export async function cancelarNota(notaId: string, justificativa: string, deps: Dependencias = {}) {
  const n = await prisma.notaFiscal.findUniqueOrThrow({ where: { id: notaId } });
  if (n.status !== "AUTORIZADA" || !n.chave || !n.protocolo) throw new FiscalError("Só é possível cancelar nota autorizada");
  if (n.modelo === "NFSE") throw new FiscalError("Use o cancelamento de NFS-e");
  const e = await empresa(n.empresaId);
  const cert = deps.cert ?? certificadoDaEmpresa(e);
  const amb: 1 | 2 = n.ambiente === "PRODUCAO" ? 1 : 2;
  const modelo = n.modelo === "NFCE" ? 65 : 55;
  const idLote = await prisma.$transaction((tx) => proximoNumero(tx, "LOTE-EVENTO"));
  const r = await new ClienteSefaz(cert, e.uf!, amb, deps.transporte).cancelar({
    modelo, chave: n.chave, protocolo: n.protocolo, justificativa, cnpj: e.cnpj, idLote, data: deps.agora,
  });
  if (!r.ok) throw new FiscalError(`SEFAZ recusou o cancelamento: ${r.cStat} - ${r.xMotivo}`);
  return prisma.$transaction(async (tx) => {
    await tx.notaEvento.create({ data: { notaId, tipo: "110111", texto: justificativa.trim(), xml: r.eventoXml + (r.retornoXml ?? ""), protocolo: r.protocolo } });
    return tx.notaFiscal.update({ where: { id: notaId }, data: { status: "CANCELADA", motivo: `${r.cStat} - ${r.xMotivo}` } });
  });
}

// ───────────── NFS-e (serviços da OS) ─────────────

const OP_SIMPLES: Record<RegimeTributario, 1 | 2 | 3> = {
  SIMPLES_NACIONAL: 3, SIMPLES_EXCESSO_SUBLIMITE: 3, MEI: 2, REGIME_NORMAL: 1,
};

export type DependenciasNfse = { cert?: Certificado; transporte?: TransporteRest; agora?: Date };

/** NFS-e (padrão nacional) dos serviços de uma OS concluída/faturada. Com `etapa`, só os serviços da etapa faturada. */
export async function emitirNfseOs(osId: string, deps: DependenciasNfse = {}, etapa?: number | null) {
  const os = await prisma.ordemServico.findUniqueOrThrow({
    where: { id: osId },
    include: { cliente: true, servicos: { include: { servico: true } }, produtos: { select: { subtotal: true, etapa: true } }, equipamentos: { orderBy: { ordem: "asc" } } },
  });
  if (etapa == null && !["CONCLUIDA", "FATURADA"].includes(os.situacao)) throw new FiscalError("Conclua ou fature a OS antes de emitir a NFS-e");
  const parte = await parteDaOs(os, etapa);
  if (!parte.servicos.length && os.servicos.length) throw new FiscalError(etapa != null ? `A etapa ${etapa} não tem serviços` : "Os serviços desta OS já foram faturados nas etapas: emita a NFS-e pela aba Etapas");
  return emitirNfse({
    // os serviços podem ser faturados por outra empresa do grupo (ex.: VFX): a NFS-e sai pelo CNPJ/certificado dela
    origemTipo: "OS", origemId: osId, osEtapa: etapa ?? null, empresaId: parte.empresaServicos, rotulo: "OS", referencia: parte.referencia, cliente: os.cliente, servicos: parte.servicos,
    extras: os.equipamentos.map((q) => `Equipamento: ${[q.equipamento, q.marca, q.modelo, q.serie].filter(Boolean).join(" ")}`),
    competencia: (etapa != null ? parte.competencia : os.saida) ?? undefined, local: os.tipoAtendimento === "VISITA" ? "cliente" : "estabelecimento",
    desconto: dividirDesconto(parte.produtos.reduce((s, i) => s + Number(i.subtotal), 0), parte.servicos.reduce((s, i) => s + Number(i.subtotal), 0), parte.desconto).servicos,
  }, deps);
}

/** NFS-e dos serviços de uma venda concretizada. */
export async function emitirNfseVenda(vendaId: string, deps: DependenciasNfse = {}) {
  const v = await prisma.venda.findUniqueOrThrow({ where: { id: vendaId }, include: { cliente: true, servicos: { include: { servico: true } }, itens: { select: { subtotal: true } } } });
  if (v.situacao !== "CONCLUIDA") throw new FiscalError("Concretize a venda antes de emitir a NFS-e");
  if (!v.cliente) throw new FiscalError("Informe o cliente da venda");
  return emitirNfse({ origemTipo: "VENDA", origemId: vendaId, empresaId: v.empresaId, rotulo: "venda", referencia: `Venda ${v.numero}`, cliente: v.cliente, servicos: v.servicos, extras: [], competencia: v.data,
    desconto: dividirDesconto(v.itens.reduce((s, i) => s + Number(i.subtotal), 0), v.servicos.reduce((s, i) => s + Number(i.subtotal), 0), Number(v.desconto)).servicos }, deps);
}

type Tomador = { documento: string | null; nome: string; email: string | null; telefone: string | null; codigoMunicipio: string | null; cep: string | null; logradouro: string | null; numero: string | null; complemento: string | null; bairro: string | null };
type ServicoNota = { quantidade: Prisma.Decimal; subtotal: Prisma.Decimal; servico: { nome: string; cnae?: string | null; codigoTributacaoNacional: string | null; codigoNbs: string | null; cIndOp?: string | null; cClassTrib?: string | null; aliquotaIss: Prisma.Decimal | null } };

async function emitirNfse(a: { origemTipo: "OS" | "VENDA"; origemId: string; osEtapa?: number | null; empresaId?: string | null; rotulo: string; referencia: string; cliente: Tomador; servicos: ServicoNota[]; extras: string[]; competencia?: Date; desconto?: number; local?: "estabelecimento" | "cliente" }, deps: DependenciasNfse) {
  const e = await empresa(a.empresaId);
  // inscrição municipal é opcional: municípios sem cadastro complementar no CNC NFS-e recusam a IM (E0120)
  if (!a.servicos.length) throw new FiscalError(`A ${a.rotulo === "OS" ? "OS" : "venda"} não tem serviços`);
  const ja = await prisma.notaFiscal.findFirst({ where: { origemTipo: a.origemTipo, origemId: a.origemId, modelo: "NFSE", status: "AUTORIZADA", ...(a.origemTipo === "OS" ? { osEtapa: a.osEtapa ?? null } : {}) } });
  if (ja) throw new FiscalError(`Já existe NFS-e autorizada para esta ${a.osEtapa != null ? `etapa da ${a.rotulo}` : a.rotulo} (DPS ${ja.numero})`);
  const codigos = [...new Set(a.servicos.map((s) => s.servico.codigoTributacaoNacional))];
  if (codigos.some((c) => !c)) throw new FiscalError(`Informe o código de tributação nacional dos serviços: ${a.servicos.filter((s) => !s.servico.codigoTributacaoNacional).map((s) => s.servico.nome).join(", ")}`);
  if (codigos.length > 1) throw new FiscalError(`A NFS-e aceita um código de serviço por nota: separe os serviços com códigos diferentes`);
  // NBS obrigatória (reforma tributária): vai em cServ/cNBS e define o IBS/CBS; preencher em Serviços › NBS dos serviços
  const semNbs = a.servicos.filter((s) => !nbsValida(s.servico.codigoNbs));
  if (semNbs.length) throw new FiscalError(`Informe o código NBS dos serviços (Serviços › NBS dos serviços): ${[...new Set(semNbs.map((s) => s.servico.nome))].join(", ")}`);

  const cert = deps.cert ?? certificadoDaEmpresa(e);
  const amb: 1 | 2 = e.ambienteNfse === "PRODUCAO" ? 1 : 2;
  // natureza de operação, apuração dos tributos, imunidade e suspensão configuradas na empresa (Configurações › Empresas)
  const cfgNfse = lerConfigNfse(e.configNfse);
  const agora = deps.agora ?? new Date();
  // valor do serviço já com a parte do desconto geral (o que foi cobrado do cliente)
  const valor = Math.round((a.servicos.reduce((s, i) => s + Number(i.subtotal), 0) - (a.desconto ?? 0)) * 100) / 100;
  if (!(valor > 0)) throw new FiscalError("O valor dos serviços (com o desconto) precisa ser maior que zero");
  const c = a.cliente;
  const serie = String(e.serieDps);
  conferirTls(cert);
  const chave = chaveDps(e.cnpj, e.serieDps, amb);
  let enviou = false;
  const nota = await prisma.$transaction(async (tx) => {
    const dados = { empresaId: e.id, cnae: a.servicos[0]?.servico.cnae?.replace(/\D/g, "") || e.cnae, modelo: "NFSE" as const, serie: e.serieDps, ambiente: amb === 1 ? "PRODUCAO" as const : "HOMOLOGACAO" as const, origemTipo: a.origemTipo, origemId: a.origemId, osEtapa: a.osEtapa ?? null, valorTotal: valor,
      // tomador gravado na nota: a lista mostra o cliente mesmo quando a OS é de outra empresa do grupo
      destinatarioNome: a.cliente.nome.slice(0, 200) };
    // DPS recusada pela Sefin (não foi registrada) e nada emitido depois dela: a nova tentativa usa o mesmo número
    const atual = (await tx.sequencia.findUnique({ where: { chave } }))?.valor;
    const recusada = atual ? await tx.notaFiscal.findFirst({
      where: { origemTipo: a.origemTipo, origemId: a.origemId, osEtapa: a.osEtapa ?? null, modelo: "NFSE", status: "REJEITADA", chave: null, empresaId: e.id, serie: e.serieDps, ambiente: dados.ambiente, numero: atual },
    }) : null;
    if (recusada && !DPS_REGISTRADA.test(recusada.motivo ?? ""))
      return tx.notaFiscal.update({ where: { id: recusada.id }, data: { ...dados, status: "RASCUNHO", xml: null, motivo: null } });
    const numero = await proximoNumero(tx, chave);
    return tx.notaFiscal.create({ data: { ...dados, numero } });
  });
  try {
    const descricao = [...a.servicos.map((s) => `${Number(s.quantidade)} x ${s.servico.nome}`), ...a.extras, a.referencia, e.infCplNfse].filter(Boolean).join(" | ");
    const competencia = a.competencia ?? agora;
    const s0 = a.servicos[0].servico;
    const ibsCbs = enviaIbsCbs(cfgNfse, competencia)
      ? tributacaoIbsCbs({ cTribNac: codigos[0], nbs: s0.codigoNbs, servico: s0, padrao: { cIndOp: cfgNfse.indicadorOperacao, cClassTrib: cfgNfse.cClassTrib }, local: a.local })
      : null;
    const { xml } = montarDps({
      tpAmb: amb, emissao: agora, competencia, ibsCbs, serie, numero: nota.numero,
      prestador: { cnpj: e.cnpj, im: cfgNfse.enviarIm ? e.inscricaoMunicipal : null, codigoMunicipio: e.codigoMunicipio!, fone: e.telefone, email: e.email, opSimpNac: OP_SIMPLES[e.regimeTributario], regApTribSN: cfgNfse.apuracao, regEspTrib: e.regimeEspecialNfse, pTotTribSN: cfgNfse.pTotTribSN },
      tomador: c.documento ? {
        documento: c.documento, nome: c.nome, email: c.email, fone: c.telefone,
        endereco: c.codigoMunicipio && c.cep && c.logradouro && c.bairro
          ? { codigoMunicipio: c.codigoMunicipio, cep: c.cep, logradouro: c.logradouro, numero: c.numero ?? "SN", complemento: c.complemento, bairro: c.bairro } : null,
      } : null,
      servico: {
        codigoMunicipioPrestacao: e.codigoMunicipio!, cTribNac: codigos[0]!, cNBS: a.servicos[0].servico.codigoNbs,
        descricao, valor, aliquotaIss: a.servicos[0].servico.aliquotaIss == null ? null : Number(a.servicos[0].servico.aliquotaIss),
        tribISSQN: cfgNfse.natureza, tpImunidade: cfgNfse.tpImunidade, suspensao: cfgNfse.tpSusp && cfgNfse.nProcesso ? { tpSusp: cfgNfse.tpSusp, nProcesso: cfgNfse.nProcesso } : null,
      },
    });
    const assinada = assinarDps(xml, cert);
    await prisma.notaFiscal.update({ where: { id: nota.id }, data: { status: "ASSINADA", xml: assinada } });
    enviou = true;
    const r = await new ClienteNfse(cert, amb, deps.transporte).emitir(assinada);
    if (r.ok) {
      return prisma.notaFiscal.update({
        where: { id: nota.id },
        data: { status: "AUTORIZADA", chave: r.chave, xml: r.xmlNfse ?? assinada, numeroNfse: numeroNfseDoXml(r.xmlNfse), motivo: r.mensagem, emitidaEm: agora },
      });
    }
    return prisma.notaFiscal.update({ where: { id: nota.id }, data: { status: "REJEITADA", motivo: r.mensagem.slice(0, 1000) } });
  } catch (err) {
    const m = (err as Error).message.slice(0, 500);
    if (!enviou || err instanceof NaoEnviadoError) await liberarNumero(nota.id, chave, nota.numero, m);
    else await prisma.notaFiscal.update({ where: { id: nota.id }, data: { status: "REJEITADA", motivo: m } });
    throw err;
  }
}

/** Recusa que indica que a DPS chegou a ser registrada (número já usado): aí a nova tentativa leva outro número. */
const DPS_REGISTRADA = /E0014|j[áa] (existe|foi)|duplicad/i;

export async function cancelarNfse(notaId: string, cMotivo: 1 | 2 | 9, motivo: string, deps: DependenciasNfse = {}) {
  const n = await prisma.notaFiscal.findUniqueOrThrow({ where: { id: notaId } });
  if (n.modelo !== "NFSE" || n.status !== "AUTORIZADA" || !n.chave) throw new FiscalError("Só é possível cancelar NFS-e autorizada");
  const e = await empresa(n.empresaId);
  const r = await new ClienteNfse(deps.cert ?? certificadoDaEmpresa(e), n.ambiente === "PRODUCAO" ? 1 : 2, deps.transporte)
    .cancelar({ cnpj: e.cnpj, chave: n.chave, cMotivo, motivo, data: deps.agora });
  if (!r.ok) throw new FiscalError(`Cancelamento recusado: ${r.mensagem}`);
  return prisma.$transaction(async (tx) => {
    await tx.notaEvento.create({ data: { notaId, tipo: "101101", texto: `${({ 1: "Erro na emissão", 2: "Serviço não prestado", 9: "Outros" } as const)[cMotivo]}: ${motivo.trim()}`, xml: r.eventoXml ?? r.pedidoXml } });
    return tx.notaFiscal.update({ where: { id: notaId }, data: { status: "CANCELADA", motivo: r.mensagem } });
  });
}
