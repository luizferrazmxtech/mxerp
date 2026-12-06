import { prisma } from "@/lib/db";
import { empresaDoDocumento, nomeLoja } from "@/lib/empresa/atual";

const r2 = (n: number) => Math.round(n * 100) / 100;

export type Cupom = NonNullable<Awaited<ReturnType<typeof dadosCupom>>>;

/**
 * Dados do cupom de conferência (não fiscal) de uma venda: empresa, itens, totais e pagamentos.
 * A consulta passa pelo filtro de empresa do prisma: venda de outra empresa não aparece.
 */
export async function dadosCupom(vendaId: string) {
  const v = await prisma.venda.findFirst({
    where: { id: vendaId },
    include: {
      cliente: { select: { nome: true, documento: true } },
      vendedor: { select: { nome: true } },
      caixa: { select: { numero: true } },
      itens: { orderBy: { ordem: "asc" }, include: { produto: { select: { codigo: true, nome: true, unidade: true } } } },
      servicos: { orderBy: { ordem: "asc" }, include: { servico: { select: { codigo: true, nome: true } } } },
      pagamentos: { include: { formaPagamento: { select: { nome: true } } } },
    },
  });
  if (!v) return null;
  const e = await empresaDoDocumento(v.empresaId);
  const itens = [
    ...v.itens.map((i) => ({ codigo: i.produto.codigo, nome: i.descricao || i.produto.nome, unidade: i.produto.unidade, quantidade: Number(i.quantidade), valorUnit: Number(i.valorUnit), desconto: Number(i.desconto), total: Number(i.subtotal) })),
    ...v.servicos.map((i) => ({ codigo: i.servico.codigo, nome: i.servico.nome, unidade: "SV", quantidade: Number(i.quantidade), valorUnit: Number(i.valorUnit), desconto: Number(i.desconto), total: Number(i.subtotal) })),
  ];
  const subtotal = r2(itens.reduce((s, i) => s + i.total, 0));
  const total = Number(v.total);
  const pagamentos = v.pagamentos.map((p) => ({ forma: p.formaPagamento.nome, valor: Number(p.valor), parcelas: p.parcelas }));
  const pago = r2(pagamentos.reduce((s, p) => s + p.valor, 0));
  const notas = await prisma.notaFiscal.findMany({ where: { origemTipo: "VENDA", origemId: v.id, modelo: "NFCE" }, select: { id: true, numero: true, status: true }, orderBy: { createdAt: "desc" } });
  return {
    id: v.id,
    numero: v.numero,
    data: v.createdAt,
    cancelada: v.situacao === "CANCELADA",
    caixa: v.caixa?.numero ?? null,
    operador: v.vendedor?.nome ?? null,
    cliente: v.cliente ? { nome: v.cliente.nome, documento: v.cliente.documento } : null,
    empresa: e ? {
      nome: nomeLoja(e), razao: e.razaoSocial, cnpj: e.cnpj, ie: e.inscricaoEstadual, telefone: e.telefone,
      endereco: [e.logradouro && `${e.logradouro}, ${e.numero || "s/n"}`, e.bairro, e.cidade && `${e.cidade}/${e.uf ?? ""}`].filter(Boolean).join(" · "),
    } : null,
    itens,
    subtotal,
    // desconto geral da venda (o dos itens já está no subtotal de cada um)
    desconto: Math.max(0, r2(subtotal + Number(v.frete) - total)),
    frete: Number(v.frete),
    total,
    pagamentos,
    troco: pago > total ? r2(pago - total) : 0,
    nfce: notas.find((n) => n.status === "AUTORIZADA") ?? null,
    observacoes: v.observacoes,
  };
}
