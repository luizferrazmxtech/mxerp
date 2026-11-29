import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { empresaPrincipalId } from "@/lib/empresa/loja";
import { nomeConfere } from "./conciliacao";
import { ehBoletoRecebido, MOTIVO_BOLETO } from "./extrato";
import type { ClienteInter } from "./inter";

/**
 * Boletos pagos no Inter que não foram emitidos pelo MXERP (os do Gestão Click, até ele ser desligado): o Inter
 * avisa o pagamento, mas não há Boleto aqui ligado à parcela, então a conta ficava "Atrasada" e a linha do extrato
 * ficava como "Boleto (cobrança Inter)" sem conta.
 *
 * Identificação pela própria cobrança, nunca pelo extrato: CPF/CNPJ do pagador = cliente da conta, valor do boleto
 * = valor da conta, e vencimento do boleto = vencimento da conta ("certa", baixa sozinha). Com o vencimento até 7
 * dias diferente, ou sem o vencimento (avisos antigos), é só "provável" e precisa de confirmação na tela.
 * Duas contas possíveis: não escolhe.
 */

const DIA = 86400000;
const D = (v: number) => new Prisma.Decimal(v.toFixed(2));
const dia = (d: Date) => d.toISOString().slice(0, 10);

/** Empresa dona da integração do Inter (a sem dona é da principal). */
export async function empresaDoInter(interId: string): Promise<string | null> {
  const r = await prisma.integracaoInter.findUnique({ where: { id: interId }, select: { empresaId: true } });
  return r?.empresaId ?? (await empresaPrincipalId());
}

/** Contas da empresa do aviso (as antigas sem empresa contam como da principal). */
async function daEmpresa(empresaId: string | null): Promise<Prisma.LancamentoWhereInput> {
  if (!empresaId) return {};
  return empresaId === (await empresaPrincipalId()) ? { OR: [{ empresaId }, { empresaId: null }] } : { empresaId };
}

type AvisoBase = {
  id: string; motivo: string; resolvidoEm: Date | null; pagadorDocumento: string | null; pagadorNome: string | null;
  valor: Prisma.Decimal | null; valorRecebido: Prisma.Decimal | null; pagoEm: Date | null; vencimento: Date | null; empresaId: string | null;
};

export type ContaIdentificada = { id: string; descricao: string; valor: number; vencimento: Date; pessoa: string | null; boletosAtivos: number };
export type Identificacao = { avisoId: string; tipo: "certa" | "provavel"; motivo: string; conta: ContaIdentificada };

/** A conta em aberto deste boleto de fora, ou null (nenhuma, ou mais de uma possível). */
export async function identificarConta(a: AvisoBase): Promise<Identificacao | null> {
  if (a.resolvidoEm || a.motivo !== "NAO_EMITIDO" || !a.pagadorDocumento || !a.pagoEm) return null;
  const nominal = Number(a.valor ?? a.valorRecebido ?? 0);
  if (!(nominal > 0)) return null;
  const ls = await prisma.lancamento.findMany({
    where: {
      AND: [
        { tipo: "RECEBER", pagoEm: null, transferenciaId: null, pessoa: { documento: a.pagadorDocumento }, valor: { gte: D(nominal - 0.01), lte: D(nominal + 0.01) } },
        await daEmpresa(a.empresaId),
      ],
    },
    select: { id: true, descricao: true, valor: true, vencimento: true, pessoa: { select: { nome: true } }, boletos: { where: { situacao: { in: ["EMITINDO", "EM_PROCESSAMENTO", "A_RECEBER", "ATRASADO", "PROTESTO"] } }, select: { id: true } } },
    orderBy: { vencimento: "asc" },
  });
  const conta = (l: (typeof ls)[number]): ContaIdentificada => ({ id: l.id, descricao: l.descricao, valor: Number(l.valor), vencimento: l.vencimento, pessoa: l.pessoa?.nome ?? null, boletosAtivos: l.boletos.length });
  if (a.vencimento) {
    const iguais = ls.filter((l) => dia(l.vencimento) === dia(a.vencimento!));
    if (iguais.length === 1) return { avisoId: a.id, tipo: "certa", motivo: "mesmo cliente, valor e vencimento do boleto", conta: conta(iguais[0]) };
    if (iguais.length > 1) return null;
    const perto = ls.filter((l) => Math.abs(l.vencimento.getTime() - a.vencimento!.getTime()) <= 7 * DIA);
    return perto.length === 1
      ? { avisoId: a.id, tipo: "provavel", motivo: `mesmo cliente e valor; o boleto vencia ${a.vencimento.toLocaleDateString("pt-BR", { timeZone: "UTC" })}`, conta: conta(perto[0]) }
      : null;
  }
  // aviso antigo, sem o vencimento do boleto: a parcela que vence perto do pagamento (o cliente costuma pagar antes)
  const pago = a.pagoEm.getTime();
  const perto = ls.filter((l) => l.vencimento.getTime() >= pago - 10 * DIA && l.vencimento.getTime() <= pago + 35 * DIA);
  return perto.length === 1 ? { avisoId: a.id, tipo: "provavel", motivo: "mesmo cliente e valor, vencimento perto do pagamento", conta: conta(perto[0]) } : null;
}

/** Prévia: as contas em aberto que os boletos de fora pagos (avisos pendentes) baixariam. Uma conta nunca vale para dois boletos. */
export async function previaBoletosDeFora(ids?: string[]) {
  const avisos = await prisma.avisoBoleto.findMany({
    where: { resolvidoEm: null, motivo: "NAO_EMITIDO", ...(ids ? { id: { in: ids } } : {}) },
    orderBy: { pagoEm: "asc" },
  });
  const achadas = (await Promise.all(avisos.map((a) => identificarConta(a)))).filter((x): x is Identificacao => !!x);
  const vezes = new Map<string, number>();
  for (const x of achadas) vezes.set(x.conta.id, (vezes.get(x.conta.id) ?? 0) + 1);
  return achadas.filter((x) => vezes.get(x.conta.id) === 1);
}

/**
 * Baixa as contas dos boletos de fora: `soCertas` (automático, ao chegar o pagamento) só as de cliente, valor e
 * vencimento iguais; `pares` (tela) só as que a prévia ainda aponta para a mesma conta. Devolve quantas baixou.
 */
export async function baixarBoletosDeFora(ids: string[] | null, opts: { soCertas?: boolean; pares?: { avisoId: string; lancamentoId: string }[]; usuario?: string; cliente?: ClienteInter } = {}) {
  const { baixarContaDoAviso } = await import("./avisosBoleto");
  const alvo = opts.pares ? opts.pares.map((p) => p.avisoId) : ids ?? undefined;
  const previa = await previaBoletosDeFora(alvo);
  let n = 0;
  for (const x of previa) {
    if (opts.soCertas && x.tipo !== "certa") continue;
    if (opts.pares && !opts.pares.some((p) => p.avisoId === x.avisoId && p.lancamentoId === x.conta.id)) continue;
    await baixarContaDoAviso(x.avisoId, x.conta.id, opts.usuario ?? "MXERP (automático)", `Boleto do sistema anterior: baixou "${x.conta.descricao}" (${x.motivo})`, { cliente: opts.cliente });
    n++;
  }
  return n;
}

const linhaLivre = (t: { situacao: string; motivo: string | null }) => t.situacao === "PENDENTE" || (t.situacao === "IGNORADA" && t.motivo === MOTIVO_BOLETO);

/**
 * Amarra a linha do extrato do pagamento (entrada "Boleto de cobrança recebido") à conta baixada pelo aviso, para a
 * conciliação mostrar a conta e a categoria. Pelo nosso número; senão mesmo valor, data até 3 dias depois e o nome
 * do pagador na descrição. Só uma linha possível; não baixa nada de novo.
 */
export async function amarrarLinhaDoAviso(avisoId: string) {
  const a = await prisma.avisoBoleto.findUnique({ where: { id: avisoId }, include: { lancamento: { select: { id: true, pagoEm: true, transacaoId: true, contaBancariaId: true } } } });
  const l = a?.lancamento;
  if (!a || !l || !l.pagoEm || l.transacaoId || !l.contaBancariaId || !a.pagoEm) return false;
  const valor = Number(a.valorRecebido ?? a.valor ?? 0);
  const ts = (await prisma.transacaoBancaria.findMany({
    where: { contaBancariaId: l.contaBancariaId, valor: D(valor), data: { gte: new Date(a.pagoEm.getTime() - DIA), lte: new Date(a.pagoEm.getTime() + 3 * DIA) }, lancamentos: { none: {} } },
    select: { id: true, descricao: true, documento: true, situacao: true, motivo: true, data: true },
  })).filter(linhaLivre);
  const pelaChave = a.nossoNumero ? ts.filter((t) => t.documento === a.nossoNumero) : [];
  const peloNome = ts.filter((t) => ehBoletoRecebido(t.descricao) && nomeConfere(t.descricao, a.pagadorNome));
  const certas = pelaChave.length ? pelaChave : peloNome;
  if (certas.length !== 1) return false;
  const t = certas[0];
  await prisma.$transaction([
    prisma.lancamento.update({ where: { id: l.id }, data: { transacaoId: t.id } }),
    prisma.transacaoBancaria.update({ where: { id: t.id }, data: { situacao: "CONCILIADA" } }),
  ]);
  return true;
}

/**
 * Linhas de boleto recebido que chegaram no extrato depois de o aviso já ter sido resolvido (conta baixada ou
 * recebimento lançado): amarra cada uma à conta do aviso. Devolve quantas amarrou.
 */
export async function amarrarAvisosNoExtrato(contaBancariaId?: string) {
  const avisos = await prisma.avisoBoleto.findMany({
    where: {
      resolvidoEm: { not: null }, pagoEm: { gte: new Date(Date.now() - 400 * DIA) },
      lancamento: { pagoEm: { not: null }, transacaoId: null, ...(contaBancariaId ? { contaBancariaId } : {}) },
    },
    select: { id: true },
  });
  let n = 0;
  for (const a of avisos) if (await amarrarLinhaDoAviso(a.id)) n++;
  return n;
}
