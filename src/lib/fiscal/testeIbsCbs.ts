import { prisma } from "@/lib/db";
import { naLoja } from "@/lib/empresa/loja";
import { certificadoDaEmpresa, type Certificado } from "./certificado";
import { lerConfigNfse } from "./configNfse";
import { nbsValida, tributacaoIbsCbs } from "./nbs";
import { ClienteNfse, assinarDps, montarDps, type TransporteRest } from "./nfse";
import type { RegimeTributario } from "@prisma/client";

const OP_SIMPLES: Record<RegimeTributario, 1 | 2 | 3> = { SIMPLES_NACIONAL: 3, SIMPLES_EXCESSO_SUBLIMITE: 3, MEI: 2, REGIME_NORMAL: 1 };
/** Série só de teste (faixa válida 1–49999), longe das séries de produção. */
export const SERIE_TESTE_IBSCBS = "49999";

/**
 * Envia à produção restrita da NFS-e Nacional (ambiente de testes, sem valor fiscal) uma DPS de R$ 1,00 da empresa já com
 * o grupo IBS/CBS, para conferir a configuração antes da obrigação (01/01/2027). Não grava nota nem mexe na numeração:
 * usa a série 49999 e o número pelo relógio. Tomador = o da última NFS-e autorizada da empresa (copiado do XML).
 */
export async function testarIbsCbsProducaoRestrita(empresaId: string, deps: { cert?: Certificado; transporte?: TransporteRest; agora?: Date } = {}) {
  const e = await prisma.empresa.findUnique({ where: { id: empresaId } });
  if (!e) throw new Error("Empresa não encontrada");
  if (!e.codigoMunicipio) throw new Error("Informe o município (código IBGE) da empresa");
  const cfg = lerConfigNfse(e.configNfse);
  const servicos = await naLoja(e.id, () => prisma.servico.findMany({
    where: { ativo: true, codigoTributacaoNacional: { not: null }, OR: [{ lojas: { isEmpty: true } }, { lojas: { has: e.id } }] },
    select: { nome: true, codigoTributacaoNacional: true, codigoNbs: true, cIndOp: true, cClassTrib: true, aliquotaIss: true }, orderBy: { nome: "asc" },
  }));
  const s = servicos.find((x) => /^\d{6}$/.test(x.codigoTributacaoNacional ?? "") && nbsValida(x.codigoNbs));
  if (!s) throw new Error("Nenhum serviço da empresa tem código de tributação nacional e NBS. Preencha em Serviços › NBS dos serviços.");
  const ultima = await prisma.notaFiscal.findFirst({ where: { empresaId: e.id, modelo: "NFSE", status: "AUTORIZADA", xml: { not: null } }, orderBy: { emitidaEm: "desc" }, select: { xml: true } });
  const toma = ultima?.xml?.match(/<toma>[\s\S]*?<\/toma>/)?.[0] ?? "";
  const agora = deps.agora ?? new Date();
  const rtc = tributacaoIbsCbs({ cTribNac: s.codigoTributacaoNacional, nbs: s.codigoNbs, servico: s, padrao: { cIndOp: cfg.indicadorOperacao, cClassTrib: cfg.cClassTrib } });
  const { xml } = montarDps({
    tpAmb: 2, emissao: agora, competencia: agora, serie: SERIE_TESTE_IBSCBS, numero: Math.floor(agora.getTime() / 1000),
    prestador: { cnpj: e.cnpj, im: cfg.enviarIm ? e.inscricaoMunicipal : null, codigoMunicipio: e.codigoMunicipio, fone: e.telefone, email: e.email, opSimpNac: OP_SIMPLES[e.regimeTributario], regApTribSN: cfg.apuracao, regEspTrib: e.regimeEspecialNfse, pTotTribSN: cfg.pTotTribSN },
    tomador: null,
    servico: { codigoMunicipioPrestacao: e.codigoMunicipio, cTribNac: s.codigoTributacaoNacional!, cNBS: s.codigoNbs, descricao: `TESTE IBS/CBS - ${s.nome}`, valor: 1, aliquotaIss: s.aliquotaIss == null ? null : Number(s.aliquotaIss), tribISSQN: cfg.natureza, tpImunidade: cfg.tpImunidade },
    ibsCbs: rtc,
  });
  const comToma = toma ? xml.replace("</prest>", `</prest>${toma}`) : xml;
  const cert = deps.cert ?? certificadoDaEmpresa(e);
  const r = await new ClienteNfse(cert, 2, deps.transporte).emitir(assinarDps(comToma, cert));
  const usado = `serviço "${s.nome}", cIndOp ${rtc.cIndOp}, CST ${rtc.cst}, cClassTrib ${rtc.cClassTrib} (${rtc.origem})`;
  return r.ok
    ? { ok: true, mensagem: `Produção restrita aceitou a NFS-e com IBS/CBS (chave ${r.chave}). Usado: ${usado}.` }
    : { ok: false, mensagem: `Produção restrita recusou: ${r.mensagem}. Usado: ${usado}.` };
}
