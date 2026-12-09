import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

/**
 * Cobranças de contrato que precisam de alguém olhar (o aviso e o cartão "Com erro" da lista de contratos):
 *  - VENDA: a venda da cobrança não foi gerada (situação ERRO).
 *  - ENVIO: a cobrança/lembrete não saiu por e-mail ou WhatsApp (envioErro), enquanto a venda não foi paga.
 *  - NFSE: a NFS-e automática foi recusada ou não emitida, e a venda ainda não tem NFS-e autorizada.
 * Corrigido (venda gerada, envio feito, conta paga ou nota autorizada), deixa de contar.
 */
export type TipoErroContrato = "VENDA" | "ENVIO" | "NFSE";
export type ErroContrato = { cobrancaId: string; referencia: string; tipo: TipoErroContrato; motivo: string; detalhe: string };

/** Cobranças com algum erro anotado (o filtro fino, de pago e nota autorizada, é feito em errosDosContratos). */
const COM_ERRO: Prisma.ContratoCobrancaWhereInput = {
  OR: [{ situacao: "ERRO" }, { envioErro: { not: null } }, { AND: [{ notaMsg: { not: null } }, { NOT: { notaMsg: { startsWith: "NFS-e nº" } } }] }],
};

/** Motivo em poucas palavras, para a lista. */
export function motivoDoErro(tipo: TipoErroContrato, texto: string): string {
  const t = texto.toLowerCase();
  if (tipo === "VENDA") return t.includes("interrompida") ? "Geração da venda interrompida" : "Venda não gerada";
  if (tipo === "NFSE") return "NFS-e não emitida";
  if (t.includes("não tem e-mail")) return "Cliente sem e-mail";
  if (t.includes("não tem celular")) return "Cliente sem WhatsApp";
  if (t.includes("boleto não emitido")) return "Boleto não emitido no Inter";
  if (t.includes("não gera boleto do inter")) return "Forma de pagamento sem boleto";
  if (t.includes("pdf do boleto")) return "PDF do boleto não saiu";
  if (t.includes("banco inter") || t.includes("boleto sozinha")) return "Boleto do Inter não configurado";
  if (t.includes("não tem contas a receber")) return "Venda sem contas a receber";
  if (/e-mail inválido|invalid|recipient|mailbox|address|550|553|501/.test(t)) return "E-mail do cliente recusado";
  if (/whatsapp|mxchat/.test(t)) return "WhatsApp não enviado";
  if (/smtp|auth|eauth|econn|etimedout|esocket|e-mail/.test(t)) return "Falha no envio do e-mail";
  return "Cobrança não enviada";
}

/** Erros por contrato (só os contratos da empresa atual; cancelados ficam de fora). */
export async function errosDosContratos(): Promise<Map<string, ErroContrato[]>> {
  const contratos = await prisma.contrato.findMany({
    where: { situacao: { not: "CANCELADO" }, cobrancas: { some: COM_ERRO } },
    select: { id: true, cobrancas: { where: COM_ERRO, orderBy: { vencimento: "desc" }, select: { id: true, referencia: true, situacao: true, erro: true, envioErro: true, notaMsg: true, vendaId: true } } },
  });
  const vendaIds = [...new Set(contratos.flatMap((c) => c.cobrancas.map((x) => x.vendaId)).filter((x): x is string => !!x))];
  const [lancs, notas] = vendaIds.length
    ? await Promise.all([
      prisma.lancamento.findMany({ where: { origemTipo: "VENDA", origemId: { in: vendaIds }, tipo: "RECEBER" }, select: { origemId: true, pagoEm: true } }),
      prisma.notaFiscal.findMany({ where: { origemTipo: "VENDA", origemId: { in: vendaIds }, modelo: "NFSE", status: "AUTORIZADA" }, select: { origemId: true } }),
    ])
    : [[], []];
  const emAberto = new Set(lancs.filter((l) => !l.pagoEm).map((l) => l.origemId));
  const comLanc = new Set(lancs.map((l) => l.origemId));
  const comNota = new Set(notas.map((n) => n.origemId));
  const r = new Map<string, ErroContrato[]>();
  for (const c of contratos) {
    const lista: ErroContrato[] = [];
    for (const x of c.cobrancas) {
      const base = { cobrancaId: x.id, referencia: x.referencia };
      if (x.situacao === "ERRO" && !x.vendaId) lista.push({ ...base, tipo: "VENDA", motivo: motivoDoErro("VENDA", x.erro ?? ""), detalhe: x.erro ?? "" });
      // pago, o envio da cobrança já não importa (venda sem conta nenhuma continua contando: é o próprio erro)
      if (x.envioErro && x.vendaId && (emAberto.has(x.vendaId) || !comLanc.has(x.vendaId))) lista.push({ ...base, tipo: "ENVIO", motivo: motivoDoErro("ENVIO", x.envioErro), detalhe: x.envioErro });
      if (x.notaMsg && !x.notaMsg.startsWith("NFS-e nº") && x.vendaId && !comNota.has(x.vendaId)) lista.push({ ...base, tipo: "NFSE", motivo: motivoDoErro("NFSE", x.notaMsg), detalhe: x.notaMsg });
    }
    if (lista.length) r.set(c.id, lista);
  }
  return r;
}
