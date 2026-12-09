import https from "node:https";
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { ler, salvar } from "./config";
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
  /** emite sozinha na rotina de hora em hora (só para os clientes com "Emitir NFS-e" marcado no cadastro) */
  automatica: boolean;
  /** GERAR: quando a mensalidade é gerada (como os contratos do MXERP); PAGAR: só depois de paga */
  quando: "GERAR" | "PAGAR";
  /** manda a nota (PDF e XML) por e-mail ao cliente */
  enviarEmail: boolean;
  /** CNPJ da empresa emissora no MXERP da MXTECH (a VFX): certificado e tributação vêm de lá */
  cnpjEmissora: string;
  /** a única coisa própria da Central: série da DPS (1 a 49999, diferente da série da emissora no MXERP) */
  serie: number;
  numeroInicial: number; // próxima DPS quando a série ainda não tem nota
  /** serviço do MXERP (código de tributação, NBS, alíquota); vazio = o mais usado nos contratos da emissora */
  servicoId: string | null;
  /** texto da nota: {mes} {vencimento} {cliente} {plano} {valor} (o texto padrão da emissora no MXERP vai no fim) */
  descricao: string;
};

export const SERIE_PADRAO = 901; // a VFX usa a 900 no MXERP
export const CNPJ_VFX = "36130603000155";
export const DESCRICAO_PADRAO = "Licença de uso do sistema MXERP (software em nuvem) - mensalidade {mes}";
export const NFSE_PADRAO: ConfigNfse = {
  automatica: false, quando: "GERAR", enviarEmail: true, cnpjEmissora: CNPJ_VFX, serie: SERIE_PADRAO, numeroInicial: 1, servicoId: null, descricao: DESCRICAO_PADRAO,
};

/** A NFS-e automática só sai sozinha para mensalidades com vencimento de até tantos dias atrás (igual aos contratos). */
export const JANELA_NOTA_DIAS = 30;

const so = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function configNfse(): Promise<ConfigNfse> {
  const salvo = (await ler("nfse")) ?? {};
  const c = { ...NFSE_PADRAO } as Record<string, unknown>;
  for (const k of Object.keys(NFSE_PADRAO)) if ((salvo as Record<string, unknown>)[k] !== undefined) c[k] = (salvo as Record<string, unknown>)[k];
  return c as ConfigNfse;
}

// ───────────── configuração da emissora, lida do MXERP da MXTECH ─────────────

/** O que o MXERP devolve em /api/central/nfse (src/lib/central/nfseCasa.ts). */
export type NfseCasa = {
  razaoSocial: string; cnpj: string; inscricaoMunicipal: string | null; codigoMunicipio: string | null; telefone: string | null; email: string | null;
  ambiente: 1 | 2; serieDps: number; infCplNfse: string | null;
  opSimpNac: 1 | 2 | 3; regEspTrib: number; enviarIm: boolean; apuracao: 1 | 2 | 3; pTotTribSN: number | null;
  natureza: 1 | 2 | 4; tpImunidade: number | null; suspensao: { tpSusp: 1 | 2; nProcesso: string } | null;
  certificado: { pfxB64: string; senha: string; validoAte: string; cnpj: string | null } | null;
  certificadoErro: string | null;
  servicos: { id: string; nome: string; cTribNac: string; cNBS: string | null; aliquotaIss: number | null; contratos: number; ibsCbs?: { cIndOp: string; cst: string; cClassTrib: string } }[];
  /** grupo IBS/CBS da reforma tributária (MXERP de antes não manda: vale "auto") */
  ibsCbs?: "auto" | "sempre" | "nunca";
};

/** Competência a partir da qual o modo "auto" manda o grupo IBS/CBS (igual a src/lib/fiscal/configNfse.ts do MXERP). */
export const INICIO_IBSCBS = "2027-01-01";
export function enviaIbsCbs(modo: NfseCasa["ibsCbs"], competencia: Date) {
  if (modo === "nunca") return false;
  if (modo === "sempre") return true;
  return new Date(competencia.getTime() - 3 * 3600000).toISOString().slice(0, 10) >= INICIO_IBSCBS;
}
export type BuscaCasa = (cnpj: string) => Promise<NfseCasa>;

/** Endereço do MXERP da MXTECH: na VPS http://app-mxtech:3000; no PC, CLIENTE_ZERO_URL. */
const urlCasa = () => process.env.CLIENTE_ZERO_URL || process.env.URL_SISTEMAS_MODELO?.replace("{slug}", process.env.CLIENTE_ZERO_SLUG || "mxtech") || "";

async function chamarCasa(rota: string, corpo: unknown) {
  const base = urlCasa();
  const segredo = process.env.CLIENTE_ZERO_SEGREDO;
  if (!base || !segredo) throw new Error("A Central ainda não tem acesso ao MXERP da MXTECH: rode ./vps/mxerp.sh atualizar na VPS");
  const r = await fetch(`${base}${rota}`, {
    method: "POST", cache: "no-store", signal: AbortSignal.timeout(20000),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${segredo}` }, body: JSON.stringify(corpo),
  });
  if (!r.ok) {
    const j = (await r.json().catch(() => null)) as { erro?: string } | null;
    throw new Error(`MXERP da MXTECH: ${j?.erro ?? `HTTP ${r.status}`}${r.status === 404 ? " (atualize o MXERP)" : ""}`);
  }
  return r;
}

export const buscarCasa: BuscaCasa = async (cnpj) => (await (await chamarCasa("/api/central/nfse", { cnpj })).json()) as NfseCasa;

/** Confere a configuração com a emissora (pura, para testar). */
export function validarConfigNfse(c: ConfigNfse, casa?: NfseCasa | null) {
  if (!Number.isInteger(c.serie) || c.serie < 1 || c.serie > 49999) throw new Error("NFS-e: a série vai de 1 a 49999 (faixa de emissão por sistema próprio)");
  if (casa && c.serie === casa.serieDps) throw new Error(`NFS-e: a série ${c.serie} é a que a ${casa.razaoSocial} usa no MXERP; use outra (padrão ${SERIE_PADRAO}) para os números não se cruzarem`);
  if (!Number.isInteger(c.numeroInicial) || c.numeroInicial < 1) throw new Error("NFS-e: o número inicial da DPS precisa ser 1 ou mais");
  if (so(c.cnpjEmissora).length !== 14) throw new Error("NFS-e: informe o CNPJ da empresa emissora");
  if (!c.descricao.trim()) throw new Error("NFS-e: informe a descrição do serviço");
}

/** O que falta na emissora para emitir (vazio = pronta). */
export function pendenciasCasa(casa: NfseCasa, servicoId: string | null) {
  const p: string[] = [];
  if (!casa.certificado) p.push(`certificado A1 (${casa.certificadoErro ?? "não enviado"})`);
  else if (new Date(casa.certificado.validoAte) < new Date()) p.push(`certificado A1 vencido em ${new Date(casa.certificado.validoAte).toLocaleDateString("pt-BR")}`);
  if (!/^\d{7}$/.test(so(casa.codigoMunicipio))) p.push("código IBGE do município");
  const sv = servicoDa(casa, servicoId);
  if (!sv) p.push(servicoId ? "o serviço escolhido não existe mais (ou está sem código de tributação nacional)" : "um serviço com código de tributação nacional");
  else if (!/^1\d{8}$/.test(so(sv.cNBS))) p.push(`a NBS do serviço ${sv.nome} (Serviços › NBS dos serviços)`);
  return p;
}

export const servicoDa = (casa: NfseCasa, servicoId: string | null) => (servicoId ? casa.servicos.find((s) => s.id === servicoId) : casa.servicos[0]) ?? null;

export async function salvarConfigNfse(d: ConfigNfse, deps: { casa?: BuscaCasa } = {}) {
  const c: ConfigNfse = { ...d, cnpjEmissora: so(d.cnpjEmissora), descricao: d.descricao.trim() };
  const casa = await (deps.casa ?? buscarCasa)(c.cnpjEmissora).catch((e) => { if (c.automatica) throw e; return null; });
  validarConfigNfse(c, casa);
  if (c.automatica && casa) {
    const p = pendenciasCasa(casa, c.servicoId);
    if (p.length) throw new Error(`Para ligar a emissão automática, acerte na ${casa.razaoSocial} no MXERP: ${p.join(", ")}`);
  }
  await salvar("nfse", c);
  return c;
}

let cacheCert: { chave: string; cert: Certificado } | null = null;
function certificadoDa(casa: NfseCasa): Certificado {
  if (!casa.certificado) throw new Error(`Certificado A1 da ${casa.razaoSocial} no MXERP: ${casa.certificadoErro ?? "não enviado"}`);
  if (cacheCert?.chave === casa.certificado.pfxB64) return cacheCert.cert;
  const cert = lerCertificado(Buffer.from(casa.certificado.pfxB64, "base64"), casa.certificado.senha);
  cacheCert = { chave: casa.certificado.pfxB64, cert };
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

export type DepsNfse = {
  cert?: Certificado; transporte?: TransporteRest; agora?: Date; ibge?: BuscaIbge; transporteBinario?: TransporteBinario;
  /** configuração da emissora no MXERP (nos testes, uma falsa) */
  casa?: BuscaCasa;
  /** DANFSe com o logo, montado pelo MXERP */
  danfseCasa?: (cnpj: string, xml: string, cancelada: boolean) => Promise<Buffer>;
};

const numeroMsg = (n: { numeroNfse: number | null; numero: number }) => (n.numeroNfse ? `NFS-e nº ${n.numeroNfse}` : `NFS-e (DPS nº ${n.numero})`);

/** Emite a NFS-e de uma mensalidade. Devolve a nota (AUTORIZADA ou REJEITADA); erro antes do envio vira exceção. */
export async function emitirNfseFatura(faturaId: string, deps: DepsNfse = {}) {
  const c = await configNfse();
  const casa = await (deps.casa ?? buscarCasa)(c.cnpjEmissora);
  validarConfigNfse(c, casa);
  const pend = pendenciasCasa(casa, c.servicoId);
  if (pend.length) throw new Error(`Falta na ${casa.razaoSocial} no MXERP: ${pend.join(", ")}`);
  const serv = servicoDa(casa, c.servicoId)!;
  const amb = casa.ambiente;
  const f = await prisma.fatura.findUniqueOrThrow({ where: { id: faturaId }, include: { cliente: { include: { plano: true } }, notas: { orderBy: { createdAt: "desc" } } } });
  if (f.situacao === "CANCELADA") throw new Error("Mensalidade cancelada: não emite NFS-e");
  if (f.cliente.interno) throw new Error("O sistema da casa não tem mensalidade");
  const ja = f.notas.find((n) => n.situacao === "AUTORIZADA");
  if (ja) throw new Error(`Esta mensalidade já tem ${numeroMsg(ja)}`);
  const cert = deps.cert ?? certificadoDa(casa);
  conferirTls(cert);
  const nfse = new ClienteNfse(cert, amb, deps.transporte);
  const agora = deps.agora ?? new Date();
  // igual à NFS-e da emissora no MXERP (src/lib/fiscal/emissao.ts): IM opcional (E0120), pTotTribSN do Simples (E0712)
  const prestador: DadosDps["prestador"] = {
    cnpj: casa.cnpj, im: casa.enviarIm ? casa.inscricaoMunicipal : null, codigoMunicipio: so(casa.codigoMunicipio), fone: casa.telefone, email: casa.email,
    opSimpNac: casa.opSimpNac, regApTribSN: casa.apuracao, regEspTrib: casa.regEspTrib, pTotTribSN: casa.pTotTribSN,
  };

  // tentativa anterior sem resposta certa (caiu a conexão, recusada): se a DPS foi registrada, só recupera a nota
  const anterior = f.notas.find((n) => n.ambiente === amb && n.serie === c.serie && ["RASCUNHO", "ASSINADA", "REJEITADA"].includes(n.situacao));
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
  const dados = { faturaId: f.id, ambiente: amb, serie: c.serie, valor, cnpjPrestador: casa.cnpj };
  // DPS recusada e não registrada: a nova tentativa usa o mesmo número (não deixa buraco na série)
  const reusar = anterior && (anterior.situacao === "RASCUNHO" || !DPS_REGISTRADA.test(anterior.motivo ?? "")) ? anterior : null;
  let nota = reusar
    ? await prisma.notaServico.update({ where: { id: reusar.id }, data: { ...dados, situacao: "RASCUNHO", xml: null, motivo: null } })
    : null;
  for (let i = 0; !nota && i < 5; i++) {
    const max = await prisma.notaServico.aggregate({ where: { ambiente: amb, serie: c.serie }, _max: { numero: true } });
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
      tpAmb: amb, emissao: agora, competencia: agora, serie: String(c.serie), numero: nota.numero, prestador,
      tomador: {
        documento: cl.documento, nome: cl.nome, email: cl.email, fone: cl.telefone,
        endereco: cMun && so(cl.cep).length === 8 && cl.logradouro && cl.bairro
          ? { codigoMunicipio: cMun, cep: cl.cep!, logradouro: cl.logradouro, numero: cl.numero || "SN", complemento: cl.complemento, bairro: cl.bairro } : null,
      },
      servico: {
        codigoMunicipioPrestacao: so(casa.codigoMunicipio), cTribNac: serv.cTribNac, cNBS: serv.cNBS,
        descricao: [descricaoDaFatura(c.descricao, f, cl, cl.plano?.nome), casa.infCplNfse].filter(Boolean).join(" | "), valor, aliquotaIss: serv.aliquotaIss,
        tribISSQN: casa.natureza, tpImunidade: casa.tpImunidade, suspensao: casa.natureza === 1 ? casa.suspensao : null,
      },
      ibsCbs: serv.ibsCbs && enviaIbsCbs(casa.ibsCbs ?? "auto", agora) ? serv.ibsCbs : null,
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
  // 1º o DANFSe do MXERP (leiaute nacional com o logo da emissora, igual às notas de lá); o portal nacional cai muito
  if (n.xml && n.situacao !== "RASCUNHO") {
    try {
      return await (deps.danfseCasa ?? danfseDoMxerp)(n.cnpjPrestador ?? (await configNfse()).cnpjEmissora, n.xml, n.situacao === "CANCELADA");
    } catch { /* tenta o do portal */ }
  }
  const cert = deps.cert ?? certificadoDa(await (deps.casa ?? buscarCasa)(n.cnpjPrestador ?? (await configNfse()).cnpjEmissora));
  const r = await (deps.transporteBinario ?? transporteBinario)(`${URL_DANFSE[n.ambiente === 1 ? 1 : 2]}/${n.chave}`, cert);
  if (r.status < 200 || r.status >= 300 || r.corpo.subarray(0, 5).toString("latin1") !== "%PDF-")
    throw new Error(r.status >= 502 && r.status <= 504 ? `portal da NFS-e Nacional fora do ar (HTTP ${r.status}), tente mais tarde` : `portal da NFS-e Nacional respondeu HTTP ${r.status}`);
  return r.corpo;
}

const danfseDoMxerp = async (cnpj: string, xml: string, cancelada: boolean) => {
  const r = await chamarCasa("/api/central/danfse", { cnpj, xml, cancelada });
  const b = Buffer.from(await r.arrayBuffer());
  if (b.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error("O MXERP não devolveu um PDF");
  return b;
};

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
  const cnpj = n.cnpjPrestador ?? (await configNfse()).cnpjEmissora;
  const casa = deps.cert ? null : await (deps.casa ?? buscarCasa)(cnpj);
  const r = await new ClienteNfse(deps.cert ?? certificadoDa(casa!), n.ambiente === 1 ? 1 : 2, deps.transporte)
    .cancelar({ cnpj, chave: n.chave, cMotivo: 9, motivo, data: deps.agora });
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
      nfseTentadaEm: null, cliente: { interno: false, emitirNota: true }, vencimento: { gte: somarDias(hoje, -JANELA_NOTA_DIAS) },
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
