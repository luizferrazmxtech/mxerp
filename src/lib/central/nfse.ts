import { prisma } from "@/lib/db";
import { naLoja, todasAsLojas } from "@/lib/empresa/loja";
import { codigoIbge } from "@/lib/cadastros/municipio";
import { emitirNfseCentral, FiscalError, type DependenciasNfse } from "@/lib/fiscal/emissao";
import { danfseDaNota } from "@/lib/fiscal/danfse";

/**
 * NFS-e das mensalidades da Central de revenda. A Central (mesma VPS) pede ao MXERP da MXTECH, com o CRON_SECRET
 * dele, a nota de cada mensalidade. Sai pelo CNPJ escolhido na Central e numa série própria, separada da série
 * que o MXERP usa no dia a dia (vendas, OS, contratos), para as numerações nunca se cruzarem.
 */
export function autorizadoCentral(req: Request) {
  const segredo = process.env.CRON_SECRET;
  return !!segredo && req.headers.get("authorization") === `Bearer ${segredo}`;
}

/** Empresas e serviços que a tela da Central oferece. */
export async function opcoesNfseCentral() {
  return todasAsLojas(async () => {
    const [empresas, servicos] = await Promise.all([
      prisma.empresa.findMany({ where: { ativa: true }, orderBy: { razaoSocial: "asc" }, select: { id: true, cnpj: true, razaoSocial: true, nomeFantasia: true, serieDps: true, ambienteNfse: true, certificadoValidade: true } }),
      prisma.servico.findMany({ where: { codigoTributacaoNacional: { not: null } }, orderBy: { nome: "asc" }, select: { id: true, codigo: true, nome: true, codigoTributacaoNacional: true, aliquotaIss: true, lojas: true } }),
    ]);
    return {
      empresas: empresas.map((e) => ({ cnpj: e.cnpj, nome: e.nomeFantasia || e.razaoSocial, serieDps: e.serieDps, ambiente: e.ambienteNfse, certificado: !!e.certificadoValidade })),
      servicos: servicos.map((s) => ({ id: s.id, nome: `${s.codigo} · ${s.nome}`, codigo: s.codigoTributacaoNacional, aliquotaIss: s.aliquotaIss == null ? null : Number(s.aliquotaIss), lojas: s.lojas })),
    };
  });
}

export type PedidoNfseCentral = {
  faturaId: string; empresaCnpj: string; servicoId: string; serieDps: number; valor: number; competencia: string; referencia: string;
  tomador: { documento: string; nome: string; email: string | null; telefone: string | null; cep: string | null; logradouro: string | null; numero: string | null; complemento: string | null; bairro: string | null; cidade: string | null; uf: string | null };
};

export type RespostaNfseCentral = { situacao: "AUTORIZADA" | "REJEITADA"; numero: number; numeroNfse: number | null; chave: string | null; motivo: string | null; ambiente: string };

const resposta = (n: { status: string; numero: number; numeroNfse: number | null; chave: string | null; motivo: string | null; ambiente: string }): RespostaNfseCentral =>
  ({ situacao: n.status === "AUTORIZADA" ? "AUTORIZADA" : "REJEITADA", numero: n.numero, numeroNfse: n.numeroNfse, chave: n.chave, motivo: n.motivo, ambiente: n.ambiente });

export async function emitirNfseMensalidade(p: PedidoNfseCentral, deps: DependenciasNfse = {}): Promise<RespostaNfseCentral> {
  if (!p.faturaId || !(p.valor > 0)) throw new FiscalError("Mensalidade sem id ou sem valor");
  const serieDps = Math.trunc(Number(p.serieDps));
  if (!(serieDps > 0) || serieDps > 99999) throw new FiscalError("Série da NFS-e inválida");
  const cnpj = String(p.empresaCnpj ?? "").replace(/\D/g, "");
  const [e, servico, ja] = await todasAsLojas(() => Promise.all([
    prisma.empresa.findUnique({ where: { cnpj } }),
    prisma.servico.findUnique({ where: { id: p.servicoId } }),
    prisma.notaFiscal.findFirst({ where: { origemTipo: "CENTRAL", origemId: p.faturaId, modelo: "NFSE", status: "AUTORIZADA" } }),
  ]));
  // já emitida (pedido repetido, ou a resposta anterior se perdeu): devolve a mesma
  if (ja) return resposta(ja);
  if (!e) throw new FiscalError(`Empresa ${cnpj} não cadastrada no MXERP`);
  if (!servico) throw new FiscalError("Serviço não encontrado no MXERP: escolha de novo nas Configurações da Central");
  if (serieDps === e.serieDps) throw new FiscalError(`A série ${serieDps} é a das NFS-e do dia a dia de ${e.nomeFantasia || e.razaoSocial}: use outra série para a Central`);
  const t = p.tomador;
  const codigoMunicipio = t.cidade && t.uf ? await codigoIbge(t.cidade, t.uf) : null;
  const competencia = /^\d{4}-\d{2}$/.test(p.competencia) ? new Date(`${p.competencia}-01T12:00:00Z`) : new Date();
  const n = await naLoja(e.id, () => emitirNfseCentral({
    faturaId: p.faturaId, empresaId: e.id, serieDps, valor: Math.round(p.valor * 100) / 100, referencia: p.referencia.slice(0, 200), competencia,
    servico: { nome: servico.nome, cnae: servico.cnae, codigoTributacaoNacional: servico.codigoTributacaoNacional, codigoNbs: servico.codigoNbs, aliquotaIss: servico.aliquotaIss },
    tomador: {
      documento: String(t.documento ?? "").replace(/\D/g, "") || null, nome: t.nome, email: t.email, telefone: t.telefone, codigoMunicipio,
      cep: t.cep?.replace(/\D/g, "") || null, logradouro: t.logradouro, numero: t.numero, complemento: t.complemento, bairro: t.bairro,
    },
  }, deps));
  return resposta(n);
}

/** PDF (DANFSe) da nota de uma mensalidade, para a Central mandar junto com o boleto. */
export async function pdfNfseMensalidade(faturaId: string) {
  const n = await todasAsLojas(() => prisma.notaFiscal.findFirst({ where: { origemTipo: "CENTRAL", origemId: faturaId, modelo: "NFSE", status: "AUTORIZADA" } }));
  if (!n) return null;
  return naLoja(n.empresaId, () => danfseDaNota(n.id));
}
