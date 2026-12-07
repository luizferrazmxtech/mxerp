import https from "node:https";
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { ler, salvar } from "./config";
import { cifrar, decifrar } from "./segredos";
import { enviarEmail } from "./email";
import { dataBR, moeda, somarDias } from "./datas";
import { autoridadesSefaz, conferirTls, lerCertificado, NaoEnviadoError, opcoesTls, type Certificado } from "./nfse/certificado";
import { ClienteNfse, URL_DANFSE, assinarDps, idDps, montarDps, type DadosDps, type TransporteRest } from "./nfse/dps";

/**
 * NFS-e (padrão nacional) das mensalidades da revenda, como a NFS-e automática dos contratos do MXERP.
 * Sai pelo CNPJ e certificado A1 da VFX INFO SERVICE (empresa de serviços do grupo), numa SÉRIE PRÓPRIA da Central:
 * a VFX também emite NFS-e pelo MXERP com a série 900; série diferente = os números de DPS nunca se cruzam.
 */

export type ConfigNfse = {
  /** emite sozinha na rotina de hora em hora */
  automatica: boolean;
  /** GERAR: quando a mensalidade é gerada (como os contratos do MXERP); PAGAR: só depois de paga */
  quando: "GERAR" | "PAGAR";
  /** manda a nota (PDF e XML) por e-mail ao cliente */
  enviarEmail: boolean;
  ambiente: 1 | 2; // 1 produção, 2 homologação (produção restrita)
  serie: number; // 1 a 49999 (faixa de aplicativo próprio)
  numeroInicial: number; // próxima DPS quando a série ainda não tem nota
  cnpj: string;
  inscricaoMunicipal: string | null;
  enviarIm: boolean;
  codigoMunicipio: string; // IBGE do prestador (7 dígitos)
  telefone: string | null;
  email: string | null;
  opSimpNac: 1 | 2 | 3; // 1 não optante, 2 MEI, 3 ME/EPP do Simples
  apuracao: 1 | 2 | 3;
  pTotTribSN: number | null;
  regEspTrib: number;
  natureza: 1 | 2 | 4;
  cTribNac: string; // 6 dígitos
  cNBS: string | null;
  aliquotaIss: number | null;
  /** texto da nota: {mes} {vencimento} {cliente} {plano} {valor} */
  descricao: string;
  certificadoCifrado: string | null;
  senhaCifrada: string | null;
  certificadoValidoAte: string | null;
  certificadoCnpj: string | null;
};

/** a VFX usa a 900 no MXERP; a Central fica com a 901 */
export const SERIE_PADRAO = 901;
export const DESCRICAO_PADRAO = "Licença de uso do sistema MXERP (software em nuvem) - mensalidade {mes}";
export const NFSE_PADRAO: ConfigNfse = {
  automatica: false, quando: "GERAR", enviarEmail: true, ambiente: 1, serie: SERIE_PADRAO, numeroInicial: 1,
  cnpj: "", inscricaoMunicipal: null, enviarIm: true, codigoMunicipio: "", telefone: null, email: null,
  opSimpNac: 3, apuracao: 1, pTotTribSN: null, regEspTrib: 0, natureza: 1, cTribNac: "", cNBS: null, aliquotaIss: null,
  descricao: DESCRICAO_PADRAO, certificadoCifrado: null, senhaCifrada: null, certificadoValidoAte: null, certificadoCnpj: null,
};

/** A NFS-e automática só sai sozinha para mensalidades com vencimento de até tantos dias atrás (igual aos contratos). */
export const JANELA_NOTA_DIAS = 30;

const so = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function configNfse(): Promise<ConfigNfse> {
  return { ...NFSE_PADRAO, ...((await ler("nfse")) ?? {}) };
}

/** Confere a configuração (pura, para testar). */
export function validarConfigNfse(c: ConfigNfse) {
  if (!Number.isInteger(c.serie) || c.serie < 1 || c.serie > 49999) throw new Error("NFS-e: a série vai de 1 a 49999 (faixa de emissão por sistema próprio)");
  if (c.serie === 900) throw new Error("NFS-e: a série 900 é a da VFX no MXERP; use outra (padrão 901) para os números não se cruzarem");
  if (!Number.isInteger(c.numeroInicial) || c.numeroInicial < 1) throw new Error("NFS-e: o número inicial da DPS precisa ser 1 ou mais");
  if (so(c.cnpj).length !== 14) throw new Error("NFS-e: informe o CNPJ do prestador (ou envie o certificado A1)");
  if (!/^\d{7}$/.test(c.codigoMunicipio)) throw new Error("NFS-e: o código IBGE do município do prestador tem 7 dígitos");
  if (!/^\d{6}$/.test(c.cTribNac)) throw new Error("NFS-e: o código de tributação nacional do serviço tem 6 dígitos (ex.: 010501)");
  if (c.cNBS && !/^\d{9}$/.test(c.cNBS)) throw new Error("NFS-e: o código NBS tem 9 dígitos");
  if (c.aliquotaIss != null && !(c.aliquotaIss > 0 && c.aliquotaIss <= 5)) throw new Error("NFS-e: a alíquota do ISS vai de 0,01 a 5%");
  if (!c.descricao.trim()) throw new Error("NFS-e: informe a descrição do serviço");
  if (c.automatica && !c.certificadoCifrado) throw new Error("NFS-e: envie o certificado A1 para ligar a emissão automática");
}

/** Salva a tela de configuração. O certificado (.pfx) e a senha ficam cifrados; vazio = mantém o atual. */
export async function salvarConfigNfse(d: Omit<ConfigNfse, "certificadoCifrado" | "senhaCifrada" | "certificadoValidoAte" | "certificadoCnpj"> & { pfx?: Buffer | null; senha?: string | null }) {
  const atual = await configNfse();
  const { pfx, senha, ...resto } = d;
  const c: ConfigNfse = { ...atual, ...resto, cnpj: so(d.cnpj), codigoMunicipio: so(d.codigoMunicipio), cTribNac: so(d.cTribNac), cNBS: so(d.cNBS) || null };
  if (pfx?.length) {
    const s = senha ?? (atual.senhaCifrada ? decifrar(atual.senhaCifrada) : "");
    const cert = lerCertificado(pfx, s);
    if (cert.validoAte < new Date()) throw new Error(`O certificado venceu em ${cert.validoAte.toLocaleDateString("pt-BR")}`);
    if (!c.cnpj && cert.cnpj) c.cnpj = cert.cnpj;
    c.certificadoCifrado = cifrar(pfx.toString("base64"));
    c.senhaCifrada = cifrar(s);
    c.certificadoValidoAte = cert.validoAte.toISOString();
    c.certificadoCnpj = cert.cnpj;
  } else if (senha && atual.certificadoCifrado) {
    lerCertificado(Buffer.from(decifrar(atual.certificadoCifrado), "base64"), senha);
    c.senhaCifrada = cifrar(senha);
  }
  if (c.certificadoCnpj && c.cnpj && c.certificadoCnpj.slice(0, 8) !== c.cnpj.slice(0, 8))
    throw new Error(`O certificado é do CNPJ ${c.certificadoCnpj}, não do prestador ${c.cnpj}`);
  validarConfigNfse(c);
  await salvar("nfse", c);
  return c;
}

let cacheCert: { chave: string; cert: Certificado } | null = null;
function certificadoDa(c: ConfigNfse): Certificado {
  if (!c.certificadoCifrado || !c.senhaCifrada) throw new Error("Envie o certificado A1 em Configurações › Nota fiscal");
  if (cacheCert?.chave === c.certificadoCifrado) return cacheCert.cert;
  const cert = lerCertificado(Buffer.from(decifrar(c.certificadoCifrado), "base64"), decifrar(c.senhaCifrada));
  cacheCert = { chave: c.certificadoCifrado, cert };
  return cert;
}

/** Texto da nota a partir do modelo (pura, para testar). */
export function descricaoDaFatura(modelo: string, f: { competencia: string; vencimento: Date; valor: unknown }, cliente: { nome: string }, plano?: string | null) {
  const mes = `${f.competencia.slice(5)}/${f.competencia.slice(0, 4)}`;
  return (modelo.trim() || DESCRICAO_PADRAO)
    .replaceAll("{mes}", mes).replaceAll("{vencimento}", dataBR(f.vencimento)).replaceAll("{cliente}", cliente.nome)
    .replaceAll("{plano}", plano ?? "").replaceAll("{valor}", moeda(Number(f.valor))).replace(/\s+/g, " ").trim();
}

/** Recusa que indica que a DPS chegou a ser registrada (número já usado): a nova tentativa leva outro número. */
const DPS_REGISTRADA = /E0014|j[áa] (existe|foi)|duplicad/i;

/** Código IBGE do município pelo CEP (ViaCEP). Falhou: a nota sai sem o endereço do tomador. */
export type BuscaIbge = (cep: string) => Promise<string | null>;
const ibgePeloCep: BuscaIbge = async (cep) => {
  const r = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal: AbortSignal.timeout(8000), cache: "no-store" });
  const j = (await r.json()) as { ibge?: string };
  return j.ibge && /^\d{7}$/.test(j.ibge) ? j.ibge : null;
};

export type DepsNfse = { cert?: Certificado; transporte?: TransporteRest; agora?: Date; ibge?: BuscaIbge; transporteBinario?: TransporteBinario };

const numeroMsg = (n: { numeroNfse: number | null; numero: number }) => (n.numeroNfse ? `NFS-e nº ${n.numeroNfse}` : `NFS-e (DPS nº ${n.numero})`);

/** Emite a NFS-e de uma mensalidade. Devolve a nota (AUTORIZADA ou REJEITADA); erro antes do envio vira exceção. */
export async function emitirNfseFatura(faturaId: string, deps: DepsNfse = {}) {
  const c = await configNfse();
  validarConfigNfse({ ...c, automatica: false });
  const f = await prisma.fatura.findUniqueOrThrow({ where: { id: faturaId }, include: { cliente: { include: { plano: true } }, notas: { orderBy: { createdAt: "desc" } } } });
  if (f.situacao === "CANCELADA") throw new Error("Mensalidade cancelada: não emite NFS-e");
  if (f.cliente.interno) throw new Error("O sistema da casa não tem mensalidade");
  const ja = f.notas.find((n) => n.situacao === "AUTORIZADA");
  if (ja) throw new Error(`Esta mensalidade já tem ${numeroMsg(ja)}`);
  const cert = deps.cert ?? certificadoDa(c);
  conferirTls(cert);
  const nfse = new ClienteNfse(cert, c.ambiente, deps.transporte);
  const agora = deps.agora ?? new Date();
  const prestador: DadosDps["prestador"] = {
    cnpj: c.cnpj, im: c.enviarIm ? c.inscricaoMunicipal : null, codigoMunicipio: c.codigoMunicipio, fone: c.telefone, email: c.email,
    opSimpNac: c.opSimpNac, regApTribSN: c.apuracao, regEspTrib: c.regEspTrib, pTotTribSN: c.pTotTribSN,
  };

  // tentativa anterior sem resposta certa (caiu a conexão, recusada): se a DPS foi registrada, só recupera a nota
  const anterior = f.notas.find((n) => n.ambiente === c.ambiente && n.serie === c.serie && ["RASCUNHO", "ASSINADA", "REJEITADA"].includes(n.situacao));
  if (anterior && anterior.situacao !== "RASCUNHO") {
    const achou = await nfse.chaveDaDps(idDps({ prestador, serie: String(anterior.serie), numero: anterior.numero })).catch(() => null);
    if (achou?.chave) {
      const b = await nfse.baixar(achou.chave).catch(() => null);
      const nota = await prisma.notaServico.update({ where: { id: anterior.id }, data: { situacao: "AUTORIZADA", chave: achou.chave, xml: b?.xml ?? anterior.xml, numeroNfse: numeroNfseDoXml(b?.xml), motivo: "NFS-e achada no portal nacional", emitidaEm: agora } });
      await depoisDeAutorizar(nota.id, c, deps);
      return nota;
    }
  }

  const valor = Number(f.valor);
  const dados = { faturaId: f.id, ambiente: c.ambiente, serie: c.serie, valor };
  // DPS recusada e não registrada: a nova tentativa usa o mesmo número (não deixa buraco na série)
  const reusar = anterior && (anterior.situacao === "RASCUNHO" || !DPS_REGISTRADA.test(anterior.motivo ?? "")) ? anterior : null;
  let nota = reusar
    ? await prisma.notaServico.update({ where: { id: reusar.id }, data: { ...dados, situacao: "RASCUNHO", xml: null, motivo: null } })
    : null;
  for (let i = 0; !nota && i < 5; i++) {
    const max = await prisma.notaServico.aggregate({ where: { ambiente: c.ambiente, serie: c.serie }, _max: { numero: true } });
    const numero = Math.max((max._max.numero ?? 0) + 1, c.numeroInicial);
    try {
      nota = await prisma.notaServico.create({ data: { ...dados, numero } });
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e; // outra rodada pegou o número
    }
  }
  if (!nota) throw new Error("Não foi possível reservar o número da DPS");

  let enviou = false;
  try {
    const cl = f.cliente;
    let cMun = cl.codigoMunicipio;
    if (!cMun && so(cl.cep).length === 8) {
      cMun = await (deps.ibge ?? ibgePeloCep)(so(cl.cep)).catch(() => null);
      if (cMun) await prisma.cliente.update({ where: { id: cl.id }, data: { codigoMunicipio: cMun } });
    }
    const { xml } = montarDps({
      tpAmb: c.ambiente, emissao: agora, competencia: agora, serie: String(c.serie), numero: nota.numero, prestador,
      tomador: {
        documento: cl.documento, nome: cl.nome, email: cl.email, fone: cl.telefone,
        endereco: cMun && so(cl.cep).length === 8 && cl.logradouro && cl.bairro
          ? { codigoMunicipio: cMun, cep: cl.cep!, logradouro: cl.logradouro, numero: cl.numero || "SN", complemento: cl.complemento, bairro: cl.bairro } : null,
      },
      servico: {
        codigoMunicipioPrestacao: c.codigoMunicipio, cTribNac: c.cTribNac, cNBS: c.cNBS,
        descricao: descricaoDaFatura(c.descricao, f, cl, cl.plano?.nome), valor, aliquotaIss: c.aliquotaIss, tribISSQN: c.natureza,
      },
    });
    const assinada = assinarDps(xml, cert);
    await prisma.notaServico.update({ where: { id: nota.id }, data: { situacao: "ASSINADA", xml: assinada } });
    enviou = true;
    const r = await nfse.emitir(assinada);
    if (!r.ok) {
      const n = await prisma.notaServico.update({ where: { id: nota.id }, data: { situacao: "REJEITADA", motivo: r.mensagem.slice(0, 1000) } });
      await prisma.fatura.update({ where: { id: f.id }, data: { nfseMsg: `NFS-e recusada: ${r.mensagem}`.slice(0, 500) } });
      return n;
    }
    const n = await prisma.notaServico.update({
      where: { id: nota.id },
      data: { situacao: "AUTORIZADA", chave: r.chave, xml: r.xmlNfse ?? assinada, numeroNfse: numeroNfseDoXml(r.xmlNfse), motivo: r.mensagem, emitidaEm: agora },
    });
    await depoisDeAutorizar(n.id, c, deps);
    return n;
  } catch (err) {
    const m = msg(err).slice(0, 500);
    // não chegou à Sefin: o número fica livre para a próxima tentativa
    if (!enviou || err instanceof NaoEnviadoError) await prisma.notaServico.update({ where: { id: nota.id }, data: { situacao: "REJEITADA", motivo: `Não enviada: ${m}`, xml: null } });
    else await prisma.notaServico.update({ where: { id: nota.id }, data: { situacao: "REJEITADA", motivo: m } });
    await prisma.fatura.update({ where: { id: f.id }, data: { nfseMsg: `NFS-e não emitida: ${m}` } });
    throw err;
  }
}

async function depoisDeAutorizar(notaId: string, c: ConfigNfse, deps: DepsNfse) {
  const n = await prisma.notaServico.findUniqueOrThrow({ where: { id: notaId } });
  let m = `${numeroMsg(n)} autorizada`;
  if (c.enviarEmail) {
    try { await enviarNotaPorEmail(n.id, deps); m += " e enviada por e-mail"; } catch (e) { m += `; e-mail não enviado: ${msg(e)}`; }
  }
  await prisma.fatura.update({ where: { id: n.faturaId }, data: { nfseMsg: m.slice(0, 500) } });
}

/** O número da NFS-e no XML autorizado (<nNFSe>), ou null. */
export function numeroNfseDoXml(xml: string | null | undefined) {
  const m = xml?.match(/<nNFSe>\s*(\d+)\s*<\/nNFSe>/);
  return m ? Number(m[1]) : null;
}

// ───────────── DANFSe (PDF do portal nacional, baixado com o certificado) ─────────────

export type TransporteBinario = (url: string, cert: Certificado) => Promise<{ status: number; corpo: Buffer }>;
const transporteBinario: TransporteBinario = (url, cert) =>
  new Promise((resolve, reject) => {
    const req = https.request(url, { method: "GET", ...opcoesTls(cert), ca: autoridadesSefaz(), timeout: 30000, headers: { Accept: "application/pdf" } }, (res) => {
      const partes: Buffer[] = [];
      res.on("data", (p) => partes.push(p));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, corpo: Buffer.concat(partes) }));
    });
    req.on("timeout", () => req.destroy(new Error("tempo esgotado")));
    req.on("error", reject);
    req.end();
  });

export async function danfsePdf(notaId: string, deps: DepsNfse = {}) {
  const n = await prisma.notaServico.findUniqueOrThrow({ where: { id: notaId } });
  if (!n.chave) throw new Error("A NFS-e ainda não foi autorizada");
  const cert = deps.cert ?? certificadoDa(await configNfse());
  const r = await (deps.transporteBinario ?? transporteBinario)(`${URL_DANFSE[n.ambiente === 1 ? 1 : 2]}/${n.chave}`, cert);
  if (r.status < 200 || r.status >= 300 || r.corpo.subarray(0, 5).toString("latin1") !== "%PDF-")
    throw new Error(r.status >= 502 && r.status <= 504 ? `portal da NFS-e Nacional fora do ar (HTTP ${r.status}), tente mais tarde` : `portal da NFS-e Nacional respondeu HTTP ${r.status}`);
  return r.corpo;
}

export const nomeNota = (n: { numeroNfse: number | null; numero: number }) => `NFSe-${n.numeroNfse ?? `DPS${n.numero}`}`;

/** Manda a NFS-e ao cliente: PDF (se o portal responder) e XML. */
export async function enviarNotaPorEmail(notaId: string, deps: DepsNfse = {}) {
  const n = await prisma.notaServico.findUniqueOrThrow({ where: { id: notaId }, include: { fatura: { include: { cliente: true } } } });
  if (n.situacao !== "AUTORIZADA") throw new Error("Só a NFS-e autorizada vai por e-mail");
  const geral = await ler("geral");
  const f = n.fatura;
  const pdf = await danfsePdf(n.id, deps).catch(() => null);
  const anexos = [...(pdf ? [{ nome: `${nomeNota(n)}.pdf`, conteudo: pdf }] : []), ...(n.xml ? [{ nome: `${nomeNota(n)}.xml`, conteudo: Buffer.from(n.xml, "utf8") }] : [])];
  await enviarEmail({
    para: f.cliente.email,
    assunto: `Nota fiscal de serviço - mensalidade MXERP ${f.competencia.slice(5)}/${f.competencia.slice(0, 4)}`,
    texto: [
      `Olá, ${f.cliente.nome}.`, "",
      `Segue a ${numeroMsg(n)} da mensalidade do sistema MXERP referente a ${f.competencia.slice(5)}/${f.competencia.slice(0, 4)}, no valor de ${moeda(Number(n.valor))}.`,
      n.chave ? `Chave de acesso: ${n.chave}` : "",
      pdf ? "" : "O PDF (DANFSe) pode ser consultado no portal da NFS-e Nacional pela chave de acesso acima; o XML vai em anexo.",
      "", geral.nomeEmpresa,
    ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n"),
    anexos,
  });
  await prisma.notaServico.update({ where: { id: n.id }, data: { emailEm: new Date() } });
}

/** Cancela a NFS-e autorizada (ex.: mensalidade cancelada). */
export async function cancelarNfse(notaId: string, motivo: string, deps: DepsNfse = {}) {
  const n = await prisma.notaServico.findUniqueOrThrow({ where: { id: notaId } });
  if (n.situacao !== "AUTORIZADA" || !n.chave) throw new Error("Só é possível cancelar NFS-e autorizada");
  const c = await configNfse();
  const r = await new ClienteNfse(deps.cert ?? certificadoDa(c), n.ambiente === 1 ? 1 : 2, deps.transporte)
    .cancelar({ cnpj: c.cnpj, chave: n.chave, cMotivo: 9, motivo, data: deps.agora });
  if (!r.ok) throw new Error(`Cancelamento recusado: ${r.mensagem}`);
  await prisma.notaServico.update({ where: { id: n.id }, data: { situacao: "CANCELADA", motivo: `Cancelada: ${motivo}`.slice(0, 1000) } });
  await prisma.fatura.update({ where: { id: n.faturaId }, data: { nfseMsg: `${numeroMsg(n)} cancelada` } });
}

/** Rotina de hora em hora: emite a NFS-e das mensalidades (uma tentativa automática por mensalidade). */
export async function processarNotas(hoje: Date, deps: DepsNfse = {}) {
  const c = await ler("nfse");
  const res = { notas: 0, erros: [] as string[] };
  if (!c?.automatica) return res;
  const faturas = await prisma.fatura.findMany({
    where: {
      nfseTentadaEm: null, cliente: { interno: false }, vencimento: { gte: somarDias(hoje, -JANELA_NOTA_DIAS) },
      situacao: c.quando === "PAGAR" ? "PAGA" : { in: ["ABERTA", "PAGA"] }, notas: { none: { situacao: "AUTORIZADA" } },
    },
    select: { id: true, competencia: true }, orderBy: { vencimento: "asc" },
  });
  for (const f of faturas) {
    await prisma.fatura.update({ where: { id: f.id }, data: { nfseTentadaEm: new Date() } });
    try {
      const n = await emitirNfseFatura(f.id, deps);
      if (n.situacao === "AUTORIZADA") res.notas++;
      else res.erros.push(`NFS-e ${f.competencia}: ${n.motivo}`);
    } catch (e) {
      res.erros.push(`NFS-e ${f.competencia}: ${msg(e)}`);
    }
  }
  return res;
}
