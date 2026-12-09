import { prisma } from "@/lib/db";
import { naLoja } from "@/lib/empresa/loja";
import { certificadoDaEmpresa } from "@/lib/fiscal/certificado";
import { lerConfigNfse } from "@/lib/fiscal/configNfse";
import { tributacaoIbsCbs } from "@/lib/fiscal/nbs";
import { gerarDanfsePdf } from "@/lib/fiscal/danfse";
import type { RegimeTributario } from "@prisma/client";

/**
 * A Central de revenda emite a NFS-e das mensalidades pela empresa de serviços do grupo (VFX) com a MESMA
 * configuração que a empresa usa aqui no MXERP (certificado, tributação, IM, correções da Sefin): só a série da DPS
 * é outra (pedido do Luiz, 07/12/2026). Estas funções entregam essa configuração e montam o DANFSe com o logo da
 * emissora, pelas rotas /api/central/*, protegidas pelo CRON_SECRET deste sistema (o da MXTECH, que a VPS passa à
 * Central). A Central não guarda o certificado: pede de novo a cada rodada.
 */

const OP_SIMPLES: Record<RegimeTributario, 1 | 2 | 3> = { SIMPLES_NACIONAL: 3, SIMPLES_EXCESSO_SUBLIMITE: 3, MEI: 2, REGIME_NORMAL: 1 };

export type NfseParaCentral = {
  razaoSocial: string; cnpj: string; inscricaoMunicipal: string | null; codigoMunicipio: string | null; telefone: string | null; email: string | null;
  ambiente: 1 | 2; serieDps: number; infCplNfse: string | null;
  opSimpNac: 1 | 2 | 3; regEspTrib: number; enviarIm: boolean; apuracao: 1 | 2 | 3; pTotTribSN: number | null;
  natureza: 1 | 2 | 4; tpImunidade: number | null; suspensao: { tpSusp: 1 | 2; nProcesso: string } | null;
  certificado: { pfxB64: string; senha: string; validoAte: string; cnpj: string | null } | null;
  certificadoErro: string | null;
  /** serviços com código de tributação nacional disponíveis na empresa (os usados nos contratos dela primeiro) */
  servicos: { id: string; nome: string; cTribNac: string; cNBS: string | null; aliquotaIss: number | null; contratos: number; ibsCbs: { cIndOp: string; cst: string; cClassTrib: string } }[];
  /** grupo IBS/CBS (reforma tributária): "auto" a partir da competência 01/01/2027, "sempre" ou "nunca" */
  ibsCbs: "auto" | "sempre" | "nunca";
};

const so = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");

export async function nfseParaCentral(cnpj: string): Promise<NfseParaCentral> {
  const e = await prisma.empresa.findFirst({ where: { cnpj: { in: [so(cnpj), cnpj] } } });
  if (!e) throw new Error(`Empresa ${cnpj} não cadastrada no MXERP da MXTECH`);
  const cfg = lerConfigNfse(e.configNfse);
  let certificado: NfseParaCentral["certificado"] = null;
  let certificadoErro: string | null = null;
  try {
    const c = certificadoDaEmpresa(e);
    certificado = { pfxB64: c.pfx.toString("base64"), senha: c.senha, validoAte: c.validoAte.toISOString(), cnpj: c.cnpj };
  } catch (err) {
    certificadoErro = (err as Error).message;
  }
  const servicos = await naLoja(e.id, async () => {
    const lista = await prisma.servico.findMany({
      where: { ativo: true, codigoTributacaoNacional: { not: null }, OR: [{ lojas: { isEmpty: true } }, { lojas: { has: e.id } }] },
      select: { id: true, nome: true, codigoTributacaoNacional: true, codigoNbs: true, cIndOp: true, cClassTrib: true, aliquotaIss: true },
      orderBy: { nome: "asc" },
    });
    const usos = await prisma.contratoServico.groupBy({ by: ["servicoId"], where: { contrato: { empresaId: e.id } }, _count: { _all: true } });
    const n = new Map(usos.map((u) => [u.servicoId, u._count._all]));
    return lista
      .filter((s) => /^\d{6}$/.test(so(s.codigoTributacaoNacional)))
      .map((s) => ({ id: s.id, nome: s.nome, cTribNac: so(s.codigoTributacaoNacional), cNBS: so(s.codigoNbs) || null, aliquotaIss: s.aliquotaIss == null ? null : Number(s.aliquotaIss), contratos: n.get(s.id) ?? 0,
        // mensalidade de sistema: serviço remoto, sem visita (cIndOp de bem móvel cai no estabelecimento)
        ibsCbs: (({ cIndOp, cst, cClassTrib }) => ({ cIndOp, cst, cClassTrib }))(tributacaoIbsCbs({ cTribNac: s.codigoTributacaoNacional, nbs: s.codigoNbs, servico: s, padrao: { cIndOp: cfg.indicadorOperacao, cClassTrib: cfg.cClassTrib } })) }))
      .sort((a, b) => b.contratos - a.contratos);
  });
  return {
    razaoSocial: e.razaoSocial, cnpj: e.cnpj, inscricaoMunicipal: e.inscricaoMunicipal, codigoMunicipio: e.codigoMunicipio, telefone: e.telefone, email: e.email,
    ambiente: e.ambienteNfse === "PRODUCAO" ? 1 : 2, serieDps: e.serieDps, infCplNfse: e.infCplNfse,
    opSimpNac: OP_SIMPLES[e.regimeTributario], regEspTrib: e.regimeEspecialNfse, enviarIm: cfg.enviarIm, apuracao: cfg.apuracao, pTotTribSN: cfg.pTotTribSN,
    natureza: cfg.natureza, tpImunidade: cfg.tpImunidade, suspensao: cfg.tpSusp && cfg.nProcesso ? { tpSusp: cfg.tpSusp, nProcesso: cfg.nProcesso } : null,
    certificado, certificadoErro, servicos, ibsCbs: cfg.ibsCbs,
  };
}

/** DANFSe no leiaute nacional com o logo da emissora (o mesmo PDF das NFS-e do MXERP), a partir do XML autorizado. */
export async function danfseParaCentral(cnpj: string, xml: string, cancelada = false) {
  const e = await prisma.empresa.findFirst({ where: { cnpj: { in: [so(cnpj), cnpj] } }, select: { logo: true } });
  return gerarDanfsePdf(xml, { logo: e?.logo ? Buffer.from(e.logo) : null, cancelada });
}

/** A Central chama com o CRON_SECRET deste sistema. */
export function autorizadoCentral(req: Request) {
  const segredo = process.env.CRON_SECRET;
  return !!segredo && req.headers.get("authorization") === `Bearer ${segredo}`;
}
