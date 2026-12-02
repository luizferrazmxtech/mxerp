import type { OrigemDocumento } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";

/** Boleto registrado no Inter (ou indo para lá): o pagador dele já foi enviado ao banco. */
const BOLETO_ATIVO = ["EMITINDO", "EM_PROCESSAMENTO", "A_RECEBER", "ATRASADO", "PROTESTO"];

/**
 * Cliente trocado na venda/OS: as contas a receber em aberto do documento passam para o cliente novo,
 * para o boleto, o link de cobrança e os avisos saírem no nome certo. Conta recebida ou com boleto já
 * registrado fica como está (o boleto no banco tem o pagador antigo). Devolve quantas ficaram de fora.
 */
export async function trocarClienteDasContas(tx: Tx, origemTipo: OrigemDocumento, origemId: string, clienteId: string) {
  const onde = { origemTipo, origemId, tipo: "RECEBER" as const, pagoEm: null, pessoaId: { not: clienteId } };
  const comBoleto = await tx.lancamento.count({ where: { ...onde, boletos: { some: { situacao: { in: BOLETO_ATIVO } } } } });
  await tx.lancamento.updateMany({ where: { ...onde, boletos: { none: { situacao: { in: BOLETO_ATIVO } } } }, data: { pessoaId: clienteId } });
  return comBoleto;
}

/** Antes de emitir o boleto: se a conta é de uma venda/OS cujo cliente mudou, passa a conta para o cliente atual. */
export async function alinharClienteDaConta(l: { id: string; origemTipo: OrigemDocumento | null; origemId: string | null; pessoaId: string | null; pagoEm: Date | null; tipo: string }) {
  if (l.tipo !== "RECEBER" || l.pagoEm || !l.origemId || (l.origemTipo !== "VENDA" && l.origemTipo !== "OS")) return false;
  const doc = l.origemTipo === "VENDA"
    ? await prisma.venda.findUnique({ where: { id: l.origemId }, select: { clienteId: true } })
    : await prisma.ordemServico.findUnique({ where: { id: l.origemId }, select: { clienteId: true } });
  if (!doc?.clienteId || doc.clienteId === l.pessoaId) return false;
  const r = await prisma.lancamento.updateMany({ where: { id: l.id, pagoEm: null, boletos: { none: { situacao: { in: BOLETO_ATIVO } } } }, data: { pessoaId: doc.clienteId } });
  return r.count > 0;
}
