import { Prisma, type FormaPagamento, type Lancamento } from "@prisma/client";
import type { Tx } from "@/lib/db";
import { categoria } from "./padroes";
import { bensDaTroca } from "@/lib/veiculos/troca";

/**
 * Troca / permuta: o cliente paga (toda a conta ou parte dela) entregando um bem. Não entra dinheiro, então a conta a
 * receber não é baixada em caixa nem em banco: o sistema lança uma conta a pagar ao cliente pelo bem recebido e as duas
 * são compensadas uma com a outra (`compensado`, sem conta bancária, fora do fluxo de caixa). A receita da venda e a
 * compra do bem ficam cada uma no seu plano de contas.
 *
 * A conta a pagar aponta para a conta a receber (`permutaDeId`, cascade): cancelar ou refazer o financeiro do
 * documento leva as duas juntas.
 */

const D = (v: number) => new Prisma.Decimal(v.toFixed(2));
export const CATEGORIA_PERMUTA = "Compra de mercadorias (estoque)";
export const FORMA_PERMUTA = "Troca / Permuta";

/** Bem recebido em troca: vira uma conta a pagar com esta descrição e este valor. */
export type BemRecebido = { descricao: string; valor: number; observacao?: string | null };

async function categoriaDaPermuta(tx: Tx, forma: Pick<FormaPagamento, "categoriaPermutaId">) {
  if (forma.categoriaPermutaId) {
    const c = await tx.categoriaFinanceira.findUnique({ where: { id: forma.categoriaPermutaId }, select: { id: true, tipo: true } });
    if (c?.tipo === "PAGAR") return c.id;
  }
  return (await categoria(tx, CATEGORIA_PERMUTA, "PAGAR")).id;
}

/**
 * Compensa uma conta a receber em aberto cuja forma é troca / permuta. `bens` descreve o que foi recebido (a soma tem
 * que fechar com a conta); sem isso, a loja de veículos procura o usado da proposta e as demais lançam um bem genérico.
 */
export async function compensarPermuta(tx: Tx, receb: Lancamento, forma: FormaPagamento, opts: { data?: Date; bens?: BemRecebido[] } = {}) {
  if (receb.tipo !== "RECEBER") throw new Error("A troca / permuta compensa uma conta a receber");
  if (receb.pagoEm) throw new Error("Esta conta já foi baixada");
  const valor = Number(receb.valor);
  if (!(valor > 0)) return receb;
  const data = opts.data ?? receb.vencimento;
  let bens = opts.bens ?? (await bensDaTroca(tx, receb));
  const soma = bens.reduce((s, b) => s + b.valor, 0);
  if (!bens.length || Math.abs(soma - valor) > 0.009) bens = [{ descricao: `Bem recebido em troca – ${receb.descricao}`, valor, observacao: bens.length ? bens.map((b) => b.descricao).join("; ") : null }];
  const categoriaId = await categoriaDaPermuta(tx, forma);
  for (const b of bens)
    await tx.lancamento.create({
      data: {
        tipo: "PAGAR", descricao: b.descricao, pessoaId: receb.pessoaId, categoriaId, formaPagamentoId: forma.id, valor: D(b.valor),
        vencimento: data, competencia: receb.competencia, pagoEm: data, valorPago: D(b.valor), compensado: true, permutaDeId: receb.id,
        empresaId: receb.empresaId, centroCustoId: receb.centroCustoId,
        observacao: [`Compensada com a conta a receber "${receb.descricao}" (troca / permuta, sem movimento de caixa)`, b.observacao].filter(Boolean).join("\n"),
      },
    });
  return tx.lancamento.update({
    where: { id: receb.id },
    data: { pagoEm: data, valorPago: receb.valor, juros: D(0), desconto: D(0), contaBancariaId: null, compensado: true, formaPagamentoId: forma.id },
  });
}

/** Estorno da troca: a conta a receber volta a ficar em aberto e a conta a pagar do bem recebido sai. */
export async function desfazerPermuta(tx: Tx, recebId: string) {
  await tx.lancamento.deleteMany({ where: { permutaDeId: recebId } });
  return tx.lancamento.update({ where: { id: recebId }, data: { pagoEm: null, valorPago: null, compensado: false } });
}

/** A forma escolhida é troca / permuta? Devolve a forma inteira para compensar. */
export async function formaDePermuta(tx: Tx, formaPagamentoId: string | null | undefined) {
  if (!formaPagamentoId) return null;
  const f = await tx.formaPagamento.findUnique({ where: { id: formaPagamentoId } });
  return f?.permuta ? f : null;
}
