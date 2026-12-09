import https from "node:https";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import { XMLParser } from "fast-xml-parser";
import { prisma } from "@/lib/db";
import { autoridadesSefaz, certificadoDaEmpresa, opcoesTls, type Certificado } from "./certificado";
import { URL_DANFSE } from "./nfse";
import { APURACOES_NFSE, IMUNIDADES_NFSE, SUSPENSOES_NFSE } from "./configNfse";

/**
 * DANFSe (PDF da NFS-e nacional). Por padrão o MXERP monta o DANFSe v2.0 (NT 008/2026) a partir do XML
 * autorizado, com o logo da empresa emissora (pedido do Luiz, 25/11/2026: como o do Gestão Click). O PDF do
 * portal (ADN) foi descontinuado em 03/08/2026 (a NT 008 passou a geração ao emissor); o `oficial` continua tentando
 * baixar com o certificado A1 da emissora e, se não vier, cai no nosso.
 */

export type RespostaBinaria = { status: number; tipo: string; corpo: Buffer };
export type TransporteBinario = (url: string, cert: Certificado) => Promise<RespostaBinaria>;

export const transporteBinario: TransporteBinario = (url, cert) =>
  new Promise((resolve, reject) => {
    const req = https.request(url, { method: "GET", ...opcoesTls(cert), ca: autoridadesSefaz(), timeout: 30000, headers: { Accept: "application/pdf" } }, (res) => {
      const partes: Buffer[] = [];
      res.on("data", (c) => partes.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, tipo: String(res.headers["content-type"] ?? ""), corpo: Buffer.concat(partes) }));
    });
    req.on("timeout", () => req.destroy(new Error("tempo esgotado")));
    req.on("error", reject);
    req.end();
  });

const ehPdf = (b: Buffer) => b.subarray(0, 5).toString("latin1") === "%PDF-";

export type Danfse = { pdf: Buffer; oficial: boolean; nome: string; motivo?: string };

/**
 * PDF da NFS-e. Padrão: o nosso DANFSe (leiaute nacional, com o logo da emissora). `oficial`: o PDF do portal
 * nacional, baixado com o certificado da empresa emissora; se o portal falhar, volta o nosso com o motivo.
 */
export async function danfseDaNota(id: string, deps: { oficial?: boolean; cert?: Certificado; transporte?: TransporteBinario } = {}): Promise<Danfse> {
  const n = await prisma.notaFiscal.findUnique({ where: { id } });
  if (!n || n.modelo !== "NFSE") throw new Error("NFS-e não encontrada");
  if (!n.chave || !["AUTORIZADA", "CANCELADA"].includes(n.status)) throw new Error("A NFS-e ainda não foi autorizada");
  const e = n.empresaId ? await prisma.empresa.findUnique({ where: { id: n.empresaId } }) : null;
  const nome = `DANFSe-${n.numeroNfse ?? n.numero}-${n.chave}.pdf`;
  let motivo: string | undefined;
  if (deps.oficial || !n.xml) {
    try {
      if (!e) throw new Error("empresa emissora não encontrada");
      const cert = deps.cert ?? certificadoDaEmpresa(e);
      const r = await (deps.transporte ?? transporteBinario)(`${URL_DANFSE[n.ambiente === "PRODUCAO" ? 1 : 2]}/${n.chave}`, cert);
      if (r.status >= 200 && r.status < 300 && ehPdf(r.corpo)) return { pdf: r.corpo, oficial: true, nome };
      motivo = r.status === 503 || r.status === 502 || r.status === 504 ? `portal da NFS-e Nacional indisponível (HTTP ${r.status})` : `portal da NFS-e Nacional respondeu HTTP ${r.status}`;
    } catch (err) {
      motivo = (err as Error).message;
    }
    if (!n.xml) throw new Error(`Não foi possível baixar o DANFSe: ${motivo}`);
  }
  // município do tomador: o XML só traz o código IBGE; o nome vem do cadastro do cliente, quando bate
  const d = lerNfse(n.xml);
  let munTomador: string | null = null;
  if (d.tomador.cMun && d.tomador.cMun !== d.emitente.cMun && d.tomador.doc) {
    const p = await prisma.pessoa.findFirst({ where: { documento: d.tomador.doc }, select: { cidade: true, uf: true } });
    if (p?.cidade) munTomador = `${p.cidade}${p.uf ? ` / ${p.uf}` : ""}`;
  }
  const pdf = await gerarDanfsePdf(n.xml, {
    logo: e?.logo ? Buffer.from(e.logo) : null, cancelada: n.status === "CANCELADA", munTomador,
    aviso: motivo ? `O PDF do portal nacional não veio (${motivo}). Este DANFSe foi montado pelo MXERP com o XML autorizado.` : null,
  });
  return { pdf, oficial: false, nome, motivo };
}

const doc = (d: string) => d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : d.length === 11 ? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4") : d;
const cepFmt = (c: string) => c.replace(/^(\d{5})(\d{3})$/, "$1-$2");
const dinheiro = (v: string) => (v === "" ? "-" : `R$ ${Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const valor = (v: string) => (v === "" ? "-" : Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const tz = { timeZone: "America/Sao_Paulo" };
const dataHora = (v: string) => (v ? `${new Date(v).toLocaleDateString("pt-BR", tz)} ${new Date(v).toLocaleTimeString("pt-BR", tz)}` : "-");
const dataSo = (v: string) => (v ? new Date(`${v.slice(0, 10)}T12:00:00Z`).toLocaleDateString("pt-BR", { timeZone: "UTC" }) : "-");
const s = (v: unknown) => (v === undefined || v === null ? "" : String(v));
/** 140101 → 14.01.01 */
const fmtTrib = (c: string) => (/^\d{6}$/.test(c) ? c.replace(/^(\d{2})(\d{2})(\d{2})$/, "$1.$2.$3") : c);
/** 120012000 → 1.2001.20.00 */
const fmtNbs = (c: string) => (/^\d{9}$/.test(c) ? c.replace(/^(\d)(\d{4})(\d{2})(\d{2})$/, "$1.$2.$3.$4") : c);
const rotulo = (lista: [number, string][], v: string) => (v === "" ? "-" : lista.find(([k]) => String(k) === v)?.[1] ?? v);
/** Percentual: "2.00" → "2,00%"; vazio → `vazio`. */
const pct = (v: string, vazio = "-") => (v === "" ? vazio : `${valor(v)}%`);
/** Soma de valores do XML (vazio quando nenhum veio). */
const soma = (...vs: string[]) => (vs.some((x) => x !== "") ? String(vs.reduce((a, x) => a + (Number(x) || 0), 0)) : "");
/** Junta com " / "; tudo vazio vira "-". */
const barra = (...vs: string[]) => (vs.some(Boolean) ? vs.map((x) => x || "-").join(" / ") : "-");
const corta = (t: string, max: number) => (t.length > max ? `${t.slice(0, max - 3)}...` : t);
const fone = (f: string) => f.replace(/^(\d{2})(\d{4,5})(\d{4})$/, "($1) $2-$3");

const SIMPLES: [number, string][] = [[1, "Não Optante"], [2, "Optante - Microempreendedor Individual (MEI)"], [3, "Optante - Microempresa ou Empresa de Pequeno Porte (ME/EPP)"], [4, "Optante Pendente"]];
const REG_ESP: [number, string][] = [[0, "Nenhum"], [1, "Ato Cooperado (Cooperativa)"], [2, "Estimativa"], [3, "Microempresa Municipal"], [4, "Notário ou Registrador"], [5, "Profissional Autônomo"], [6, "Sociedade de Profissionais"], [9, "Outros"]];
const TRIB_ISSQN: [number, string][] = [[1, "Operação Tributável"], [2, "Imunidade"], [3, "Exportação de Serviço"], [4, "Não Incidência"]];
const RETENCAO: [number, string][] = [[1, "Não Retido"], [2, "Retido pelo Tomador"], [3, "Retido pelo Intermediário"]];
const BENEFICIO: [number, string][] = [[1, "Alíquota Diferenciada"], [2, "Redução da BC"], [3, "Isenção"], [4, "Outros"]];
const RET_PIS_COFINS: [number, string][] = [
  [0, "PIS/COFINS/CSLL Não Retidos"], [1, "PIS/COFINS Retidos"], [2, "PIS/COFINS Não Retidos"], [3, "PIS/COFINS/CSLL Retidos"], [4, "PIS/COFINS Retidos, CSLL Não Retido"],
  [5, "PIS Retido, COFINS/CSLL Não Retido"], [6, "COFINS Retido, PIS/CSLL Não Retido"], [7, "PIS Não Retido, COFINS/CSLL Retidos"], [8, "PIS/COFINS Não Retidos, CSLL Retido"], [9, "COFINS Não Retido, PIS/CSLL Retidos"],
];
/** cStat da NFS-e (leiaute nacional). */
const SITUACAO: [number, string][] = [[100, "NFS-e Gerada"], [101, "NFS-e de Substituição Gerada"], [102, "NFS-e de Decisão Judicial"], [103, "NFS-e Avulsa"], [107, "NFS-e MEI"]];
/** finNFSe do grupo IBSCBS. */
const FINALIDADE: [number, string][] = [[0, "NFS-e regular"], [1, "NFS-e de crédito"], [2, "NFS-e de débito"]];
const EMITENTE: [number, string][] = [[1, "Prestador"], [2, "Tomador"], [3, "Intermediário"]];
/** Código IBGE da UF (2 primeiros dígitos do município) → sigla. */
const UF_IBGE: Record<string, string> = {
  "11": "RO", "12": "AC", "13": "AM", "14": "RR", "15": "PA", "16": "AP", "17": "TO", "21": "MA", "22": "PI", "23": "CE", "24": "RN", "25": "PB", "26": "PE", "27": "AL", "28": "SE", "29": "BA",
  "31": "MG", "32": "ES", "33": "RJ", "35": "SP", "41": "PR", "42": "SC", "43": "RS", "50": "MS", "51": "MT", "52": "GO", "53": "DF",
};
export const ufDoMunicipio = (cMun: string) => UF_IBGE[cMun.slice(0, 2)] ?? "";

type No = Record<string, unknown>;
const no = (v: unknown): No => (v && typeof v === "object" ? (v as No) : {});

/** Pessoa da DPS (toma, interm ou IBSCBS/dest): documento, nome, endereço nacional ou exterior. */
function pessoa(p: No) {
  const end = no(p.end), nac = no(end.endNac), ext = no(end.endExt);
  return {
    existe: Object.keys(p).length > 0,
    doc: s(p.CNPJ || p.CPF || p.NIF), im: s(p.IM), nome: s(p.xNome), fone: s(p.fone), email: s(p.email),
    cMun: s(nac.cMun), cep: s(nac.CEP || ext.cEndPost), cidadeExt: s(ext.xCidade), pais: s(ext.cPais),
    endereco: [s(end.xLgr), s(end.nro), s(end.xCpl), s(end.xBairro)].filter(Boolean).join(", "),
  };
}

/** Lê o XML da NFS-e autorizada (NFSe/infNFSe com a DPS dentro), inclusive os grupos IBS/CBS da reforma tributária. */
export function lerNfse(xml: string) {
  const raiz = no(new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@", parseTagValue: false }).parse(xml));
  const inf = no(no(raiz.NFSe).infNFSe);
  const dps = no(no(no(inf.DPS).infDPS));
  const emit = no(inf.emit), end = no(emit.enderNac);
  const prest = no(dps.prest), reg = no(prest.regTrib);
  const toma = pessoa(no(dps.toma)), interm = pessoa(no(dps.interm));
  const servNo = no(dps.serv), serv = no(servNo.cServ), loc = no(servNo.locPrest), compl = no(servNo.infoCompl);
  const val = no(inf.valores), valDps = no(dps.valores);
  const trib = no(valDps.trib), tribMun = no(trib.tribMun), tribFed = no(trib.tribFed), pisCofins = no(tribFed.piscofins), totTrib = no(trib.totTrib);
  const desc = no(valDps.vDescCondIncond), susp = no(tribMun.exigSusp), bm = no(tribMun.BM);
  const vTotTrib = no(totTrib.vTotTrib), pTotTrib = no(totTrib.pTotTrib);
  // reforma tributária: o que foi declarado na DPS (infDPS/IBSCBS) e o que a Sefin calculou (infNFSe/IBSCBS)
  const ibsDps = no(dps.IBSCBS), gIbsCbs = no(no(no(ibsDps.valores).trib).gIBSCBS);
  const ibs = no(inf.IBSCBS), ibsVal = no(ibs.valores), ibsUf = no(ibsVal.uf), ibsMun = no(ibsVal.mun), cbs = no(ibsVal.fed);
  const tot = no(ibs.totCIBS), gIbs = no(tot.gIBS), gCbs = no(tot.gCBS);
  return {
    chave: s(inf["@Id"]).replace(/^NFS/, ""), numero: s(inf.nNFSe), emitidaEm: s(inf.dhProc), local: s(inf.xLocEmi), localPrestacao: s(inf.xLocPrestacao),
    localIncidencia: s(inf.xLocIncid), cLocIncid: s(inf.cLocIncid), tribNac: s(inf.xTribNac), tribMunTexto: s(inf.xTribMun), nbsTexto: s(inf.xNBS), ambGer: s(inf.ambGer), cStat: s(inf.cStat), outrasInf: s(val.xOutInf),
    tpAmb: s(dps.tpAmb), dhEmiDps: s(dps.dhEmi), competencia: s(dps.dCompet), serieDps: s(dps.serie), numeroDps: s(dps.nDPS), tpEmit: s(dps.tpEmit),
    substituida: s(no(dps.subst).chSubstda),
    emitente: {
      doc: s(emit.CNPJ || emit.CPF), im: s(emit.IM), nome: s(emit.xNome), fantasia: s(emit.xFant), cMun: s(end.cMun), uf: s(end.UF), cep: s(end.CEP),
      endereco: [s(end.xLgr), s(end.nro), s(end.xCpl), s(end.xBairro)].filter(Boolean).join(", "), fone: s(emit.fone), email: s(emit.email),
      simples: s(reg.opSimpNac), apuracao: s(reg.regApTribSN), regEsp: s(reg.regEspTrib),
    },
    tomador: toma, intermediario: interm,
    servico: {
      codigo: s(serv.cTribNac), codigoMun: s(serv.cTribMun), nbs: s(serv.cNBS), descricao: s(serv.xDescServ), cLocPrestacao: s(loc.cLocPrestacao), cPaisPrestacao: s(loc.cPaisPrestacao),
      infCompl: s(compl.xInfComp), docTec: s(compl.idDocTec), docRef: s(compl.docRef), pedido: s(compl.xPed), itemPedido: s(no(compl.gItemPed).xItemPed),
      obra: s(no(servNo.obra).cObra), evento: s(no(servNo.atvEvento).idAtvEvt),
    },
    trib: {
      tribISSQN: s(tribMun.tribISSQN), cPaisResult: s(tribMun.cPaisResult), tpImunidade: s(tribMun.tpImunidade), tpSusp: s(susp.tpSusp), nProcesso: s(susp.nProcesso), bm: s(bm.nBM), vRedBCBM: s(bm.vRedBCBM),
      tpRet: s(tribMun.tpRetISSQN), irrf: s(tribFed.vRetIRRF), cp: s(tribFed.vRetCP), csll: s(tribFed.vRetCSLL), pis: s(pisCofins.vPis), cofins: s(pisCofins.vCofins), tpRetPisCofins: s(pisCofins.tpRetPisCofins),
      pTotTribSN: s(totTrib.pTotTribSN), indTotTrib: s(totTrib.indTotTrib),
      vTotTribFed: s(vTotTrib.vTotTribFed), vTotTribEst: s(vTotTrib.vTotTribEst), vTotTribMun: s(vTotTrib.vTotTribMun),
      pTotTribFed: s(pTotTrib.pTotTribFed), pTotTribEst: s(pTotTrib.pTotTribEst), pTotTribMun: s(pTotTrib.pTotTribMun),
    },
    valores: {
      servico: s(no(valDps.vServPrest).vServ), descIncond: s(desc.vDescIncond), descCond: s(desc.vDescCond), deducoes: s(val.vCalcDR), tpBM: s(val.tpBM), calcBm: s(val.vCalcBM),
      base: s(val.vBC), aliquota: s(val.pAliqAplic), iss: s(val.vISSQN), retencoes: s(val.vTotalRet), liquido: s(val.vLiq),
    },
    ibscbs: {
      declarado: Object.keys(ibsDps).length > 0, calculado: Object.keys(ibs).length > 0,
      finalidade: s(ibsDps.finNFSe), indFinal: s(ibsDps.indFinal), cIndOp: s(ibsDps.cIndOp), indDest: s(ibsDps.indDest), destinatario: pessoa(no(ibsDps.dest)),
      cst: s(gIbsCbs.CST), cClassTrib: s(gIbsCbs.cClassTrib), imovel: s(no(ibsDps.imovel).inscImobFisc),
      cLocalidadeIncid: s(ibs.cLocalidadeIncid), xLocalidadeIncid: s(ibs.xLocalidadeIncid),
      base: s(ibsVal.vBC), reeRepRes: s(ibsVal.vCalcReeRepRes),
      pIBSUF: s(ibsUf.pIBSUF), pRedAliqUF: s(ibsUf.pRedAliqUF), pAliqEfetUF: s(ibsUf.pAliqEfetUF),
      pIBSMun: s(ibsMun.pIBSMun), pRedAliqMun: s(ibsMun.pRedAliqMun), pAliqEfetMun: s(ibsMun.pAliqEfetMun),
      pCBS: s(cbs.pCBS), pRedAliqCBS: s(cbs.pRedAliqCBS), pAliqEfetCBS: s(cbs.pAliqEfetCBS),
      vIBSUF: s(no(gIbs.gIBSUFTot).vIBSUF), vIBSMun: s(no(gIbs.gIBSMunTot).vIBSMun), vIBSTot: s(gIbs.vIBSTot), vCBS: s(gCbs.vCBS), vTotNF: s(tot.vTotNF),
    },
  };
}
export type Nfse = ReturnType<typeof lerNfse>;

type Doc = InstanceType<typeof PDFDocument>;
// leiaute da NT 008 (DANFSe v2.0): A4 retrato, uma página, 4 colunas de ~5,1 cm, linhas de 0,5 pt, borda de 1 pt
const M = 12, W = 595.28 - 2 * M, PAG_H = 841.89, C = W / 4, RH = 18.5;
const F = "Helvetica", FB = "Helvetica-Bold";
const CINZA = "#f2f2f2", LINHA = "#000000";

type Cel = { r: string; v?: string; cols?: number; fundo?: boolean };

/** Campo: título 6 pt negrito, conteúdo 7 pt normal (uma linha, reticências). */
function campo(pdf: Doc, x: number, y: number, w: number, c: Cel, h = RH, ident = false) {
  if (c.fundo) pdf.save().rect(x, y, w, h).fill(CINZA).restore();
  pdf.fillColor("black").font(FB).fontSize(ident ? 6.6 : 6).text(c.r, x + 3, y + 2, { width: w - 6, lineBreak: false, ellipsis: true });
  pdf.font(F).fontSize(7.4).text(c.v || "-", x + 3, y + (ident ? 9.5 : 9), { width: w - 6, lineBreak: false, ellipsis: true });
}
/** Linha horizontal de largura total. */
const traco = (pdf: Doc, y: number) => pdf.lineWidth(0.5).strokeColor(LINHA).moveTo(M, y).lineTo(M + W, y).stroke();

/**
 * Bloco com título em caixa alta na 1ª coluna (fundo cinza) e linhas de campos. Na 1ª linha a coluna do título fica
 * reservada (as células começam na 2ª); nas demais as células ocupam as 4 colunas.
 */
function bloco(pdf: Doc, y: number, titulo: string, linhas: Cel[][]) {
  traco(pdf, y);
  pdf.save().rect(M, y, C, RH).fill(CINZA).restore();
  pdf.fillColor("black").font(FB).fontSize(7).text(titulo, M + 3, y + 3, { width: C - 6 });
  linhas.forEach((cels, i) => {
    let x = M + (i === 0 ? C : 0);
    for (const c of cels) { const w = C * (c.cols ?? 1); campo(pdf, x, y, w, c); x += w; }
    y += RH;
  });
  return y;
}
/** Bloco de uma frase só (destinatário = tomador, intermediário não identificado...). */
function frase(pdf: Doc, y: number, texto: string) {
  traco(pdf, y);
  pdf.fillColor("black").font(F).fontSize(7.4).text(texto, M, y + 2.5, { width: W, align: "center" });
  return y + 11;
}

/** DANFSe v2.0 (NT SE/CGNFS-e 008/2026), montado com o XML autorizado, com o logo da empresa emissora no lugar do logo NFS-e. */
export async function gerarDanfsePdf(xml: string, o: { logo?: Buffer | null; cancelada?: boolean; substituida?: boolean; munTomador?: string | null; aviso?: string | null } = {}): Promise<Buffer> {
  const d = lerNfse(xml);
  const pdf = new PDFDocument({ size: "A4", margin: 0, info: { Title: `DANFSe ${d.numero}`, Author: d.emitente.nome } });
  const partes: Buffer[] = [];
  pdf.on("data", (c: Buffer) => partes.push(c));
  const fim = new Promise<Buffer>((ok) => pdf.on("end", () => ok(Buffer.concat(partes))));
  const homolog = d.tpAmb === "2";
  const e = d.emitente, t = d.tomador, tb = d.trib, v = d.valores, r = d.ibscbs;
  const munUf = (nome: string, cMun: string) => [nome, ufDoMunicipio(cMun)].filter(Boolean).join(" / ");
  const munEmit = munUf(d.local, e.cMun) || (e.uf ? `${d.local} / ${e.uf}` : d.local);
  const munDe = (p: ReturnType<typeof pessoa>, alt?: string | null) =>
    p.cidadeExt ? [p.cidadeExt, p.pais].filter(Boolean).join(" / ") : p.cMun && p.cMun === e.cMun ? munEmit : alt ?? (p.cMun ? ufDoMunicipio(p.cMun) : "");
  const ibgeCep = (p: { cMun: string; cep: string }) => [p.cMun, p.cep && /^\d{8}$/.test(p.cep) ? cepFmt(p.cep) : p.cep].filter(Boolean).join(" / ");
  const ateFim2026 = !d.competencia || d.competencia.slice(0, 10) <= "2026-12-31";

  // borda da página
  pdf.lineWidth(1).strokeColor(LINHA).rect(M, M, W, PAG_H - 2 * M).stroke();

  // 1. cabeçalho: logo | DANFSe v2.0 | município e ambiente
  let y = M;
  const hCab = 50;
  pdf.save().rect(M, y, W, hCab).fill(CINZA).restore();
  let comLogo = false;
  if (o.logo) {
    try { pdf.image(o.logo, M + 6, y + 5, { fit: [C * 1.3 - 12, hCab - 10], align: "center", valign: "center" }); comLogo = true; } catch { /* formato que o pdfkit não lê */ }
  }
  if (!comLogo) pdf.fillColor("black").font(FB).fontSize(10).text(e.fantasia || e.nome, M + 6, y + hCab / 2 - 7, { width: C * 1.3 - 12, align: "center" });
  pdf.fillColor("black").font(FB).fontSize(11).text("DANFSe v2.0", M + C * 1.3, y + 11, { width: C * 1.5, align: "center" })
    .fontSize(10).text("Documento Auxiliar da NFS-e", M + C * 1.3, y + 24, { width: C * 1.5, align: "center" });
  if (homolog) pdf.fillColor("#e00000").font(FB).fontSize(8).text("NFS-e SEM VALIDADE JURÍDICA", M + C * 1.3, y + 37, { width: C * 1.5, align: "center" }).fillColor("black");
  const x3 = M + C * 2.8 + 4, w3 = C * 1.2 - 8;
  pdf.font(F).fontSize(8.5).text(`Município: ${munEmit || "-"}`, x3, y + 9, { width: w3, lineBreak: false, ellipsis: true });
  pdf.fontSize(6.5)
    .text(`Ambiente Gerador: ${d.ambGer || "-"}${d.ambGer === "1" ? " (Prefeitura)" : d.ambGer === "2" ? " (Sefin Nacional)" : ""}`, x3, y + 23, { width: w3 })
    .text(`Tipo de Ambiente: ${d.tpAmb || "-"}${homolog ? " (Homologação)" : d.tpAmb === "1" ? " (Produção)" : ""}`, x3, y + 32, { width: w3 });
  y += hCab;

  // 2. dados da NFS-e (3 colunas) e QR Code (4ª coluna)
  traco(pdf, y);
  const yQr = y, RI = 20;
  campo(pdf, M, y, C * 3, { r: "CHAVE DE ACESSO DA NFS-E", v: d.chave }, RI, true); y += RI;
  [[{ r: "NÚMERO DA NFS-E", v: d.numero }, { r: "COMPETÊNCIA DA NFS-E", v: dataSo(d.competencia) }, { r: "DATA E HORA DA EMISSÃO DA NFS-E", v: dataHora(d.emitidaEm) }],
    [{ r: "NÚMERO DA DPS", v: d.numeroDps }, { r: "SÉRIE DA DPS", v: d.serieDps }, { r: "DATA E HORA DA EMISSÃO DA DPS", v: dataHora(d.dhEmiDps) }],
    [{ r: "EMITENTE DA NFS-E", v: rotulo(EMITENTE, d.tpEmit || "1"), fundo: true }, { r: "SITUAÇÃO DA NFS-E", v: rotulo(SITUACAO, d.cStat) },
      { r: "FINALIDADE", v: r.finalidade ? rotulo(FINALIDADE, r.finalidade) : "-" }]] .forEach((cels: Cel[]) => {
    cels.forEach((c, i) => campo(pdf, M + C * i, y, C, c, RI, true));
    y += RI;
  });
  const qr = await QRCode.toBuffer(`https://www.nfse.gov.br/ConsultaPublica/?tpc=1&chave=${d.chave}`, { margin: 0, width: 220 });
  const lado = 46;
  pdf.image(qr, M + C * 3 + (C - lado) / 2, yQr + 3, { width: lado, height: lado });
  pdf.font(F).fontSize(5.6).fillColor("black")
    .text("A autenticidade desta NFS-e pode ser verificada pela leitura deste código QR ou pela consulta da chave de acesso no portal nacional da NFS-e", M + C * 3 + 4, yQr + lado + 6, { width: C - 8, align: "center" });

  // 3. prestador / fornecedor
  y = bloco(pdf, y, "PRESTADOR / FORNECEDOR", [
    [{ r: "CNPJ / CPF / NIF", v: doc(e.doc) }, { r: "Indicador Municipal (Inscrição)", v: e.im }, { r: "Telefone", v: fone(e.fone) }],
    [{ r: "Nome / Nome Empresarial", v: e.nome, cols: 2 }, { r: "Município / Sigla UF", v: munEmit }, { r: "Código IBGE / CEP", v: ibgeCep(e) }],
    [{ r: "Endereço", v: e.endereco, cols: 2 }, { r: "E-mail", v: e.email, cols: 2 }],
    [{ r: "Simples Nacional na Data de Competência", v: rotulo(SIMPLES, e.simples), cols: 2 }, { r: "Regime de Apuração Tributária pelo SN", v: e.apuracao ? rotulo(APURACOES_NFSE, e.apuracao) : "-", cols: 2 }],
  ]);

  // 4. tomador / adquirente
  const blocoPessoa = (titulo: string, p: ReturnType<typeof pessoa>, comIm: boolean, alt?: string | null) => bloco(pdf, y, titulo, [
    [{ r: "CNPJ / CPF / NIF", v: p.doc ? doc(p.doc) : "-" }, comIm ? { r: "Indicador Municipal (Inscrição)", v: p.im } : { r: "", v: " " }, { r: "Telefone", v: fone(p.fone) }],
    [{ r: "Nome / Nome Empresarial", v: p.nome, cols: 2 }, { r: "Município / Sigla UF", v: munDe(p, alt) }, { r: "Código IBGE / CEP", v: ibgeCep(p) }],
    [{ r: "Endereço", v: p.endereco, cols: 2 }, { r: "E-mail", v: p.email, cols: 2 }],
  ]);
  y = t.existe ? blocoPessoa("TOMADOR / ADQUIRENTE", t, true, o.munTomador) : frase(pdf, y, "TOMADOR / ADQUIRENTE NÃO IDENTIFICADO NA NFS-e");

  // 5. destinatário da operação
  y = r.indDest === "1" && r.destinatario.existe ? blocoPessoa("DESTINATÁRIO DA OPERAÇÃO", r.destinatario, false)
    : frase(pdf, y, t.existe ? "O DESTINATÁRIO É O PRÓPRIO TOMADOR/ADQUIRENTE DA OPERAÇÃO" : "DESTINATÁRIO DA OPERAÇÃO NÃO IDENTIFICADO NA NFS-e");

  // 6. intermediário
  y = d.intermediario.existe ? blocoPessoa("INTERMEDIÁRIO DA OPERAÇÃO", d.intermediario, true) : frase(pdf, y, "INTERMEDIÁRIO DA OPERAÇÃO NÃO IDENTIFICADO NA NFS-e");

  // 7. serviço prestado
  const pais = d.servico.cPaisPrestacao || (d.servico.cLocPrestacao ? "BR" : "");
  const localPrest = [d.localPrestacao, d.servico.cLocPrestacao ? ufDoMunicipio(d.servico.cLocPrestacao) : "", pais].filter(Boolean).join(" / ");
  y = bloco(pdf, y, "SERVIÇO PRESTADO", [[
    { r: "Código de Tributação Nacional / Municipal", v: [fmtTrib(d.servico.codigo), d.servico.codigoMun].filter(Boolean).join(" / ") },
    { r: "Código da NBS", v: fmtNbs(d.servico.nbs) }, { r: "Local da Prestação / Sigla UF / País", v: localPrest },
  ]]);
  const descTrib = d.tribMunTexto || d.tribNac;
  if (descTrib && !d.servico.codigo.startsWith("99")) {
    pdf.font(F).fontSize(7.4);
    const h = Math.min(pdf.heightOfString(corta(descTrib, 167), { width: W - 6 }), 20) + 4;
    pdf.text(corta(descTrib, 167), M + 3, y + 2, { width: W - 6, height: h });
    y += h;
  }
  pdf.font(FB).fontSize(6).text("Descrição do Serviço", M + 3, y + 1, { width: W - 6 });
  pdf.font(F).fontSize(7.4);
  const descServ = corta(d.servico.descricao || "-", 1297);
  const hDesc = Math.max(22, pdf.heightOfString(descServ, { width: W - 6 }) + 4);
  pdf.text(descServ, M + 3, y + 8, { width: W - 6 });
  y += 8 + hDesc;

  // 8. tributação municipal (ISSQN)
  const paisInc = tb.cPaisResult || (d.cLocIncid ? "BR" : "");
  const incid = [d.localIncidencia, d.cLocIncid ? ufDoMunicipio(d.cLocIncid) : "", paisInc].filter(Boolean).join(" / ");
  y = tb.tribISSQN ? bloco(pdf, y, "TRIBUTAÇÃO MUNICIPAL (ISSQN)", [
    [{ r: "Tipo de Tributação do ISSQN", v: rotulo(TRIB_ISSQN, tb.tribISSQN) }, { r: "Município / Sigla UF / País de Incidência do ISSQN", v: incid || munEmit, cols: 2 }],
    [{ r: "Regime Especial de Tributação do ISSQN", v: rotulo(REG_ESP, e.regEsp || "0") }, { r: "Tipo de Imunidade do ISSQN", v: tb.tpImunidade ? rotulo(IMUNIDADES_NFSE, tb.tpImunidade) : "-" },
      { r: "Suspensão da Exigibilidade do ISSQN", v: tb.tpSusp ? rotulo(SUSPENSOES_NFSE, tb.tpSusp) : "-" }, { r: "Número Processo Suspensão", v: tb.nProcesso }],
    [{ r: "Benefício Municipal", v: v.tpBM ? rotulo(BENEFICIO, v.tpBM) : tb.bm }, { r: "Cálculo do BM", v: dinheiro(v.calcBm || tb.vRedBCBM) },
      { r: "Total Deduções/Reduções", v: dinheiro(soma(v.deducoes, r.reeRepRes)) }, { r: "Desconto Incondicionado", v: dinheiro(v.descIncond) }],
    [{ r: "BC ISSQN", v: dinheiro(v.base) }, { r: "Alíquota Aplicada", v: pct(v.aliquota) }, { r: "Retenção do ISSQN", v: rotulo(RETENCAO, tb.tpRet) }, { r: "ISSQN Apurado", v: dinheiro(v.iss) }],
  ]) : frase(pdf, y, "OPERAÇÃO NÃO SUJEITA AO ISSQN");

  // 9. tributação federal (exceto CBS); PIS/COFINS só para competência até 31/12/2026
  const pisCofinsRetidos = tb.tpRetPisCofins === "1";
  const linhasFed: Cel[][] = [[{ r: "IRRF", v: dinheiro(tb.irrf) }, { r: "Contribuição Previdenciária - Retida", v: dinheiro(tb.cp) },
    { r: "Contribuições Sociais - Retidas", v: dinheiro(pisCofinsRetidos ? soma(tb.csll, tb.pis, tb.cofins) : tb.csll) }]];
  if (ateFim2026) linhasFed.push([{ r: "PIS - Débito Apuração Própria", v: pisCofinsRetidos ? dinheiro("0") : dinheiro(tb.pis) },
    { r: "COFINS - Débito Apuração Própria", v: pisCofinsRetidos ? dinheiro("0") : dinheiro(tb.cofins) },
    { r: "Descrição Contrib. Sociais - Retidas", v: tb.tpRetPisCofins ? rotulo(RET_PIS_COFINS, tb.tpRetPisCofins) : "-", cols: 2 }]);
  y = bloco(pdf, y, "TRIBUTAÇÃO FEDERAL (EXCETO CBS)", linhasFed);

  // 10. tributação IBS / CBS
  const ufInc = r.cLocalidadeIncid ? ufDoMunicipio(r.cLocalidadeIncid) : "";
  y = bloco(pdf, y, "TRIBUTAÇÃO IBS / CBS", [
    [{ r: "CST / cClassTrib", v: barra(r.cst, r.cClassTrib) }, { r: "Indicador de Operação / Código IBGE Incidência / Município Incidência / Sigla UF", v: barra(r.cIndOp, r.cLocalidadeIncid, r.xLocalidadeIncid, ufInc), cols: 2 }],
    [{ r: "Exclusões e Reduções da Base de Cálculo", v: r.calculado ? dinheiro(soma(v.descIncond, v.descCond, r.reeRepRes, v.iss, tb.pis, tb.cofins) || "0") : "-" },
      { r: "Base de Cálculo Após Exclusões e Reduções", v: dinheiro(r.base) },
      { r: "Red. Alíquota IBS / Red. Alíquota CBS", v: barra(pct(r.pRedAliqUF, ""), pct(r.pRedAliqMun, ""), pct(r.pRedAliqCBS, "")) },
      { r: "Alíquota - IBS UF / IBS Mun", v: barra(pct(r.pIBSUF, ""), pct(r.pIBSMun, "")) }],
    [{ r: "Alíq. Efetiva Municipal - IBS", v: pct(r.pAliqEfetMun) }, { r: "Valor Apurado Municipal - IBS", v: dinheiro(r.vIBSMun) },
      { r: "Alíq. Efetiva Estadual - IBS", v: pct(r.pAliqEfetUF) }, { r: "Valor Apurado Estadual - IBS", v: dinheiro(r.vIBSUF) }],
    [{ r: "Valor Total Apurado - IBS", v: dinheiro(r.vIBSTot) }, { r: "Alíquota - CBS", v: pct(r.pCBS) }, { r: "Alíquota Efetiva - CBS", v: pct(r.pAliqEfetCBS) }, { r: "Valor Total Apurado - CBS", v: dinheiro(r.vCBS) }],
  ]);

  // 11. valor total
  y = bloco(pdf, y, "VALOR TOTAL DA NFS-E", [
    [{ r: "Valor da Operação / Serviço", v: dinheiro(v.servico) }, { r: "Desconto Incondicionado", v: dinheiro(v.descIncond) }, { r: "Desconto Condicionado", v: dinheiro(v.descCond) }],
    [{ r: "Total das Retenções (ISSQN / Federais)", v: dinheiro(v.retencoes) }, { r: "Valor Líquido da NFS-e", v: dinheiro(v.liquido || v.servico) },
      { r: "Total do IBS/CBS", v: r.calculado ? dinheiro(soma(r.vIBSTot, r.vCBS)) : "-" }, { r: "Valor Líquido da NFS-e + IBS/CBS", v: dinheiro(r.vTotNF), fundo: true }],
  ]);

  // 12. informações complementares (ordem fixa, separadas por |, até 2000 caracteres)
  const sv = d.servico;
  const totTributos = tb.pTotTribSN ? `Total aproximado dos tributos (Lei 12.741/2012): ${valor(tb.pTotTribSN)}% (Simples Nacional)`
    : tb.vTotTribFed || tb.vTotTribEst || tb.vTotTribMun ? `Total aproximado dos tributos (Lei 12.741/2012): Federais ${dinheiro(tb.vTotTribFed)}, Estaduais ${dinheiro(tb.vTotTribEst)}, Municipais ${dinheiro(tb.vTotTribMun)}`
      : tb.pTotTribFed || tb.pTotTribEst || tb.pTotTribMun ? `Total aproximado dos tributos (Lei 12.741/2012): Federais ${pct(tb.pTotTribFed)}, Estaduais ${pct(tb.pTotTribEst)}, Municipais ${pct(tb.pTotTribMun)}`
        : tb.indTotTrib === "0" ? "Total aproximado dos tributos: não informado (Decreto 8.264/2014)" : "";
  const inf = corta([
    sv.infCompl && `Inf. Cont.: ${sv.infCompl}`, d.substituida && `NFS-e Subst.: ${d.substituida}`, sv.docRef && `Doc. Ref.: ${sv.docRef}`, sv.obra && `Obra: ${sv.obra}`,
    r.imovel && `Insc. Imob.: ${r.imovel}`, sv.evento && `Evento: ${sv.evento}`, sv.docTec && `Doc. Téc.: ${sv.docTec}`, sv.pedido && `Pedido: ${sv.pedido}${sv.itemPedido ? ` item ${sv.itemPedido}` : ""}`,
    d.outrasInf, totTributos, o.aviso ?? "",
  ].filter(Boolean).join(" | "), 2000);
  traco(pdf, y);
  pdf.save().rect(M, y, W, 11).fill(CINZA).restore();
  pdf.fillColor("black").font(FB).fontSize(7).text("INFORMAÇÕES COMPLEMENTARES", M + 3, y + 2.5, { width: W - 6 });
  y += 11;
  traco(pdf, y);
  pdf.font(F).fontSize(7);
  const hInf = Math.max(30, pdf.heightOfString(inf || "-", { width: W - 6 }) + 6);
  pdf.text(inf || "-", M + 3, y + 3, { width: W - 6 });
  y += hInf;

  // 13. canhoto (opcional) no pé da página
  const hc = 24, yc = Math.max(y + 6, PAG_H - M - hc);
  if (yc + hc <= PAG_H - M + 0.5) {
    pdf.lineWidth(0.5).dash(3, { space: 2 }).moveTo(M, yc - 3).lineTo(M + W, yc - 3).stroke().undash();
    traco(pdf, yc);
    campo(pdf, M, yc, C, { r: "Data Cientificação", v: " " }, hc);
    campo(pdf, M + C, yc, C * 2, { r: "Identificação e Assinatura", v: " " }, hc);
    campo(pdf, M + C * 3, yc, C, { r: "Nº NFS-e / Chave NFS-e", v: " " }, hc);
    pdf.font(F).fontSize(5.6).text(`${d.numero} / ${d.chave}`, M + C * 3 + 3, yc + 9, { width: C - 6 });
    pdf.lineWidth(0.5).moveTo(M + C, yc).lineTo(M + C, yc + hc).moveTo(M + C * 3, yc).lineTo(M + C * 3, yc + hc).stroke();
  }

  // marcas d'água: cancelada / substituída (cinza, diagonal)
  if (o.cancelada || o.substituida) {
    pdf.save().rotate(-35, { origin: [297, 420] }).font(FB).fontSize(64).fillColor("#a6a6a6").opacity(0.3)
      .text(o.cancelada ? "CANCELADA" : "SUBSTITUÍDA", 0, 385, { width: 595, align: "center" }).restore();
  }
  pdf.end();
  return fim;
}
