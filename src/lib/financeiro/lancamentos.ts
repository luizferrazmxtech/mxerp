import { Prisma, type OrigemDocumento } from "@prisma/client";
import type { Tx } from "@/lib/db";
import { garantirPadroes } from "./padroes";
import { diaSP, somarDias } from "@/lib/datas";
import { LOJA_ATUAL, sqlDaEstrutura } from "@/lib/empresa/loja";
import { baixarTaxas, calculoDaForma, estornarTaxas, lancarTaxa, trocarFormaDaConta, usaTabela } from "./taxas";
import { compensarPermuta, desfazerPermuta, formaDePermuta } from "./permuta";

/** `parcelas`: nº de vezes; `bandeira`: só cartão (calcula a taxa pela tabela da forma). */
export type Pagamento = { formaPagamentoId: string; valor: number; parcelas?: number; bandeira?: string | null };

const D = (v: number) => new Prisma.Decimal(v.toFixed(2));

/** Divide em parcelas com centavos na primeira, para fechar o total exato. */
export function dividirParcelas(valor: number, n: number): number[] {
  const centavos = Math.round(valor * 100);
  const base = Math.floor(centavos / n);
  const resto = centavos - base * n;
  return Array.from({ length: n }, (_, i) => (base + (i === 0 ? resto : 0)) / 100);
}

/**
 * Gera contas a receber de um documento. Formas à vista (prazo 0) já entram
 * como recebidas no Caixa; as demais vencem a cada `diasPrazo`.
 */
export async function gerarRecebimentos(
  tx: Tx,
  args: {
    origemTipo: OrigemDocumento;
    origemId: string;
    pessoaId?: string | null;
    descricao: string;
    categoriaId: string;
    pagamentos: Pagamento[];
    data?: Date;
  },
) {
  await garantirPadroes(tx);
  const data = diaSP(args.data ?? new Date());
  const caixa = await tx.contaBancaria.findUniqueOrThrow({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: "Caixa" } } });
  for (const p of args.pagamentos) {
    const forma = await tx.formaPagamento.findUniqueOrThrow({ where: { id: p.formaPagamentoId } });
    const n = Math.max(1, p.parcelas ?? 1);
    if (usaTabela(forma)) {
      // cartão com tabela de taxas: a maquininha antecipa as parcelas, então tudo vence no prazo do grupo da
      // bandeira (Visa/Master na hora) e cai na conta da forma; a taxa vira despesa ligada à conta a receber
      const calc = calculoDaForma(forma, p.valor, p.bandeira, n);
      const vencimento = somarDias(data, calc.prazoDias ?? forma.diasPrazo);
      // com a conciliação do PagSeguro (EDI) ligada, fica uma conta por parcela (o extrato vem por parcela) e é o
      // extrato que dá a baixa com a data e a taxa reais
      const edi = forma.pagseguro && (await ediPagSeguroLigado(tx));
      const partes = edi ? dividirParcelas(p.valor, calc.vezes) : [p.valor];
      const recebido = calc.prazoDias === 0 && !!forma.contaBancariaId && !edi;
      for (let i = 0; i < partes.length; i++) {
        const k = partes.length;
        const l = await tx.lancamento.create({
          data: {
            tipo: "RECEBER", descricao: k > 1 ? `${args.descricao} (${i + 1}/${k})` : args.descricao, pessoaId: args.pessoaId ?? null, categoriaId: args.categoriaId,
            formaPagamentoId: forma.id, contaBancariaId: recebido ? forma.contaBancariaId : null, valor: D(partes[i]), vencimento, competencia: data,
            pagoEm: recebido ? data : null, valorPago: recebido ? D(partes[i]) : null, parcela: i + 1, totalParcelas: k,
            origemTipo: args.origemTipo, origemId: args.origemId, observacao: calc.rotulo || null,
          },
        });
        await lancarTaxa(tx, l, forma, calculoDaForma(forma, partes[i], p.bandeira, n));
      }
      continue;
    }
    const valores = dividirParcelas(p.valor, n);
    for (let i = 0; i < n; i++) {
      const vencimento = somarDias(data, forma.diasPrazo * (i + 1));
      // troca / permuta não entra em caixa nem banco: fica em aberto e é compensada logo abaixo
      const aVista = forma.diasPrazo === 0 && !forma.permuta;
      // à vista cai na conta da forma (ex.: PIX do PagSeguro cai na conta PagSeguro); sem conta, no Caixa
      const conta = aVista && forma.contaBancariaId ? forma.contaBancariaId : caixa.id;
      const l = await tx.lancamento.create({
        data: {
          tipo: "RECEBER",
          descricao: n > 1 ? `${args.descricao} (${i + 1}/${n})` : args.descricao,
          pessoaId: args.pessoaId ?? null,
          categoriaId: args.categoriaId,
          formaPagamentoId: forma.id,
          contaBancariaId: aVista ? conta : null,
          valor: D(valores[i]),
          vencimento,
          competencia: data,
          pagoEm: aVista ? data : null,
          valorPago: aVista ? D(valores[i]) : null,
          parcela: i + 1,
          totalParcelas: n,
          origemTipo: args.origemTipo,
          origemId: args.origemId,
        },
      });
      if (forma.permuta) { await compensarPermuta(tx, l, forma, { data }); continue; }
      // taxa fixa da forma (ex.: PIX com taxa): sem taxa (0), nada é lançado
      if (Number(forma.taxa) > 0) await lancarTaxa(tx, l, forma, calculoDaForma(forma, valores[i]));
    }
  }
}

/** Conciliação do PagSeguro pelo extrato (EDI) ligada nesta empresa? */
async function ediPagSeguroLigado(tx: Tx) {
  const c = (await tx.configuracao.findUnique({ where: { chave: "pagseguro" } }))?.valor as { ativo?: boolean; edi?: boolean } | undefined;
  return !!(c?.ativo && c?.edi);
}

/** O documento tem contas no financeiro (próprias ou agrupadas num título de agrupamento). */
export async function temContas(tx: Tx, origemTipo: OrigemDocumento, origemId: string) {
  return (await tx.lancamento.count({ where: { origemTipo, origemId } })) + (await tx.lancamentoAgrupado.count({ where: { origemTipo, origemId } })) > 0;
}

/**
 * Remove os lançamentos em aberto de um documento (cancelamento). Recusa se já houver recebido.
 * `filtro` limita às contas de uma parte da OS (ex.: { osEtapa: null } = só as da conclusão, mantendo as etapas faturadas).
 */
export async function cancelarRecebimentos(tx: Tx, origemTipo: OrigemDocumento, origemId: string, forcar = false, filtro: { osEtapa?: number | null } = {}) {
  // a conta foi agrupada com outras num título: só dá para mexer depois de desagrupar (senão o título fica errado)
  const agrupada = await tx.lancamentoAgrupado.findFirst({ where: { origemTipo, origemId, ...filtro }, select: { lancamento: { select: { descricao: true } } } });
  if (agrupada) throw new Error(`A conta a receber deste documento foi agrupada no título "${agrupada.lancamento.descricao}" do financeiro: desagrupe o título antes (Financeiro › abra o título › Desagrupar)`);
  // compensada por troca / permuta não é dinheiro recebido: sai junto com a conta a pagar do bem (cascade)
  const pagos = await tx.lancamento.count({ where: { origemTipo, origemId, ...filtro, pagoEm: { not: null }, compensado: false } });
  if (pagos && !forcar) throw new Error("Há parcelas já recebidas. Estorne o recebimento antes de cancelar (menu ⋮ › Ver financeiro › ⋮ da conta › Estornar baixa).");
  await tx.lancamento.deleteMany({ where: { origemTipo, origemId, ...filtro } });
}

/** Mesmo dia N meses depois; se o mês não tem o dia (31/01 → fevereiro), cai no último dia do mês. */
export function somarMeses(d: Date, meses: number) {
  const ano = d.getUTCFullYear(), mes = d.getUTCMonth() + meses;
  const ultimo = new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ano, mes, Math.min(d.getUTCDate(), ultimo), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()));
}

/** Lançamento manual (conta a pagar/receber), com parcelas mensais. */
export async function criarLancamentos(
  tx: Tx,
  args: {
    tipo: "PAGAR" | "RECEBER";
    descricao: string;
    categoriaId: string;
    pessoaId?: string | null;
    valorTotal: number;
    parcelas?: number;
    primeiroVencimento: Date;
    competencia?: Date;
    formaPagamentoId?: string | null;
    contaBancariaId?: string | null;
    centroCustoId?: string | null;
    observacao?: string | null;
    pago?: boolean;
  },
) {
  if (!(args.valorTotal > 0)) throw new Error("Informe um valor maior que zero");
  const n = Math.max(1, args.parcelas ?? 1);
  const valores = dividirParcelas(args.valorTotal, n);
  const criados = [];
  for (let i = 0; i < n; i++) {
    const venc = somarMeses(args.primeiroVencimento, i);
    criados.push(
      await tx.lancamento.create({
        data: {
          tipo: args.tipo,
          descricao: n > 1 ? `${args.descricao} (${i + 1}/${n})` : args.descricao,
          categoriaId: args.categoriaId,
          pessoaId: args.pessoaId ?? null,
          formaPagamentoId: args.formaPagamentoId ?? null,
          contaBancariaId: args.contaBancariaId ?? null,
          centroCustoId: args.centroCustoId || null,
          observacao: args.observacao || null,
          valor: D(valores[i]),
          vencimento: venc,
          competencia: args.competencia ?? venc,
          parcela: i + 1,
          totalParcelas: n,
          pagoEm: args.pago && i === 0 ? venc : null,
          valorPago: args.pago && i === 0 ? D(valores[i]) : null,
        },
      }),
    );
  }
  return criados;
}

/** Registra o pagamento/recebimento de um lançamento. */
export async function baixarLancamento(
  tx: Tx,
  id: string,
  args: {
    data: Date; contaBancariaId: string; juros?: number; desconto?: number; valorPago?: number;
    /** forma usada no pagamento (undefined = mantém a da conta); a taxa do cartão acompanha a troca */
    formaPagamentoId?: string | null; bandeira?: string | null; vezes?: number | null;
  },
) {
  let l = await tx.lancamento.findUniqueOrThrow({ where: { id } });
  if (l.pagoEm) throw new Error("Lançamento já baixado");
  // baixa escolhendo troca / permuta: em vez de entrar numa conta bancária, compensa com a conta a pagar do bem recebido
  const permuta = l.tipo === "RECEBER" ? await formaDePermuta(tx, args.formaPagamentoId) : null;
  if (permuta) {
    await tx.lancamento.deleteMany({ where: { taxaDeId: id, transacaoId: null } });
    return compensarPermuta(tx, l, permuta, { data: args.data });
  }
  if (args.formaPagamentoId !== undefined) l = await trocarFormaDaConta(tx, id, args.formaPagamentoId, { bandeira: args.bandeira, vezes: args.vezes });
  const juros = args.juros ?? 0;
  const desconto = args.desconto ?? 0;
  const valorPago = args.valorPago ?? Number(l.valor) + juros - desconto;
  const r = await tx.lancamento.update({
    where: { id },
    data: { pagoEm: args.data, contaBancariaId: args.contaBancariaId, juros: D(juros), desconto: D(desconto), valorPago: D(valorPago) },
  });
  if (r.tipo === "RECEBER") await baixarTaxas(tx, r);
  return r;
}

export async function estornarLancamento(tx: Tx, id: string) {
  const l = await tx.lancamento.findUniqueOrThrow({ where: { id }, select: { transferenciaId: true, compensado: true, permutaDeId: true } });
  if (l.transferenciaId) throw new Error("Isto é uma transferência entre contas: exclua a transferência em vez de estornar");
  if (l.permutaDeId) throw new Error("Esta conta a pagar é o bem recebido numa troca / permuta: estorne a conta a receber que ela compensou");
  if (l.compensado) return desfazerPermuta(tx, id);
  const r = await tx.lancamento.update({ where: { id }, data: { pagoEm: null, valorPago: null, juros: D(0), desconto: D(0) } });
  await estornarTaxas(tx, id);
  return r;
}

/** Saldo atual de cada conta: saldo inicial + recebido - pago. */
export async function saldosContas(tx: Tx) {
  const daEmpresa = await sqlDaEstrutura(`c."empresaId"`);
  return tx.$queryRaw<{ id: string; nome: string; saldo: number }[]>`
    SELECT c.id, c.nome,
           (c."saldoInicial" + COALESCE(SUM(CASE WHEN l.tipo = 'RECEBER' THEN l."valorPago" ELSE -l."valorPago" END), 0))::float AS saldo
      FROM "ContaBancaria" c
      LEFT JOIN "Lancamento" l ON l."contaBancariaId" = c.id AND l."pagoEm" IS NOT NULL
     WHERE c.ativa ${daEmpresa}
     GROUP BY c.id ORDER BY c.nome`;
}
