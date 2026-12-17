"use server";

import { revalidatePath } from "next/cache";
import type { GrupoDre, Prisma, TipoLancamento } from "@prisma/client";
import { lerTabela, tipoCartao, type TabelaTaxas } from "./taxasCartao";
import { prisma } from "@/lib/db";
import { exigirUsuario } from "@/lib/auth/atual";
import { parseDia } from "@/lib/datas";
import { lerNumero } from "@/lib/itens/tipos";
import { excluirCategoria, excluirCentroCusto, salvarCategoria, salvarCentroCusto } from "./plano";
import { excluirTransferencia, transferirEntreContas } from "./transferencias";
import { baixarContaDoAviso, encerrarAviso, lancarRecebimentoDoAviso } from "./avisosBoleto";
import type { Resultado } from "@/components/financeiro/FormAcao";

const GER = ["ADMIN", "GERENTE"] as const;
const str = (x: FormDataEntryValue | null) => String(x ?? "").trim();
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function tentar(fn: () => Promise<unknown>, ok: string, caminho: string, ir?: string): Promise<Resultado> {
  try {
    await fn();
  } catch (e) {
    return { ok: false, mensagem: msg(e) };
  }
  revalidatePath(caminho);
  return { ok: true, mensagem: ok, ir };
}

export async function salvarCategoriaAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario([...GER]);
  const id = str(form.get("id")) || undefined;
  return tentar(
    () => prisma.$transaction((tx) => salvarCategoria(tx, {
      id, nome: str(form.get("nome")), codigo: str(form.get("codigo")) || null,
      tipo: str(form.get("tipo")) as TipoLancamento, grupoDre: str(form.get("grupoDre")) as GrupoDre,
      paiId: str(form.get("paiId")) || null, ativa: form.get("ativa") !== "0",
    })),
    id ? "Plano de contas salvo" : "Plano de contas cadastrado", "/financeiro/plano-contas", "/financeiro/plano-contas",
  );
}

export async function excluirCategoriaAcao(id: string) {
  await exigirUsuario([...GER]);
  const r = await tentar(() => prisma.$transaction((tx) => excluirCategoria(tx, id)), "Plano de contas excluído", "/financeiro/plano-contas");
  return r!;
}

export async function salvarCentroAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario([...GER]);
  const id = str(form.get("id")) || undefined;
  return tentar(
    () => prisma.$transaction((tx) => salvarCentroCusto(tx, { id, nome: str(form.get("nome")), ativo: form.get("ativo") !== "0" })),
    id ? "Centro de custo salvo" : "Centro de custo cadastrado", "/financeiro/centros-custo", "/financeiro/centros-custo",
  );
}

export async function excluirCentroAcao(id: string) {
  await exigirUsuario([...GER]);
  return (await tentar(() => prisma.$transaction((tx) => excluirCentroCusto(tx, id)), "Centro de custo excluído", "/financeiro/centros-custo"))!;
}

export async function transferirAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario([...GER]);
  return tentar(
    () => prisma.$transaction((tx) => transferirEntreContas(tx, {
      origemId: str(form.get("origemId")), destinoId: str(form.get("destinoId")),
      valor: lerNumero(str(form.get("valor"))) ?? 0, data: parseDia(str(form.get("data"))),
      descricao: str(form.get("descricao")) || undefined, observacao: str(form.get("observacao")) || null,
    })),
    "Transferência registrada", "/financeiro/transferencias",
  );
}

export async function excluirTransferenciaAcao(id: string) {
  await exigirUsuario([...GER]);
  return (await tentar(() => prisma.$transaction((tx) => excluirTransferencia(tx, id)), "Transferência excluída", "/financeiro/transferencias"))!;
}

export async function salvarContaBancariaAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario([...GER]);
  const id = str(form.get("id"));
  const nome = str(form.get("nome"));
  if (!nome) return { ok: false, mensagem: "Informe o nome da conta" };
  const data = {
    nome, banco: str(form.get("banco")) || null, agencia: str(form.get("agencia")) || null, conta: str(form.get("conta")) || null,
    saldoInicial: lerNumero(str(form.get("saldoInicial"))) ?? 0, ativa: form.get("ativa") !== "0",
  };
  return tentar(
    async () => {
      const dup = await prisma.contaBancaria.findFirst({ where: { nome: { equals: nome, mode: "insensitive" }, NOT: id ? { id } : undefined } });
      if (dup) throw new Error(`Já existe a conta "${dup.nome}"`);
      if (id) {
        const antes = await prisma.contaBancaria.findUniqueOrThrow({ where: { id } });
        // o Caixa é usado pelo PDV e pelos recebimentos à vista: o nome não pode mudar
        if (antes.nome === "Caixa" && nome !== "Caixa") throw new Error("A conta Caixa é usada pelo PDV: o nome não pode mudar");
        if (antes.nome === "Caixa" && !data.ativa) throw new Error("A conta Caixa é usada pelo PDV: não pode ser desativada");
        await prisma.contaBancaria.update({ where: { id }, data });
      } else await prisma.contaBancaria.create({ data });
    },
    id ? "Conta salva" : "Conta cadastrada", "/financeiro/contas", "/financeiro/contas",
  );
}

export async function resolverAvisoBoletoAcao(_: Resultado, form: FormData): Promise<Resultado> {
  const u = await exigirUsuario([...GER]);
  const id = str(form.get("id"));
  const como = str(form.get("como"));
  return tentar(
    () => como === "lancar" ? lancarRecebimentoDoAviso(id, { categoriaId: str(form.get("categoriaId")), descricao: str(form.get("descricao")) }, u.nome)
      : como === "baixar" ? baixarContaDoAviso(id, str(form.get("lancamentoId")), u.nome)
      : encerrarAviso(id, str(form.get("explicacao")), u.nome),
    "Aviso resolvido", "/financeiro/avisos-boletos", "/financeiro/avisos-boletos",
  );
}

/** Avisos de boletos: busca no Inter os boletos de fora (Gestão Click) pagos desde a data, sem baixar nada. */
export async function buscarBoletosDeForaAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario([...GER]);
  const texto = str(form.get("desde"));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(texto)) return { ok: false, mensagem: "Informe a data inicial" };
  let r = { lidos: 0, novos: 0 };
  const res = await tentar(async () => {
    const { buscarBoletosPagosDeFora } = await import("./boletos");
    r = await buscarBoletosPagosDeFora(parseDia(texto));
  }, "", "/financeiro/avisos-boletos");
  return res?.ok ? { ok: true, mensagem: `${r.lidos} boleto(s) pago(s) no Inter conferido(s); ${r.novos} aviso(s) novo(s). Confira a prévia abaixo antes de baixar.`, ir: "/financeiro/avisos-boletos" } : res;
}

/** Avisos de boletos: baixa as contas marcadas na prévia (cada par aviso:conta é conferido de novo antes). */
export async function baixarBoletosDeForaAcao(_: Resultado, form: FormData): Promise<Resultado> {
  const u = await exigirUsuario([...GER]);
  const pares = form.getAll("par").map(String).map((p) => p.split(":")).filter((p) => p.length === 2 && p[0] && p[1]).map(([avisoId, lancamentoId]) => ({ avisoId, lancamentoId }));
  if (!pares.length) return { ok: false, mensagem: "Marque ao menos uma conta" };
  let n = 0;
  const res = await tentar(async () => {
    const { baixarBoletosDeFora } = await import("./boletoDeFora");
    n = await baixarBoletosDeFora(null, { pares, usuario: u.nome });
  }, "", "/financeiro/avisos-boletos");
  revalidatePath("/financeiro/conciliacao");
  return res?.ok ? { ok: true, mensagem: `${n} conta(s) baixada(s)${n < pares.length ? `; ${pares.length - n} mudou desde a prévia e ficou para conferir` : ""}`, ir: "/financeiro/avisos-boletos" } : res;
}

/** Financeiro › Opções auxiliares › Formas de pagamento: cadastro com conta de destino, prazo e taxas. */
export async function salvarFormaPagamentoAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario([...GER]);
  const id = str(form.get("id"));
  const nome = str(form.get("nome"));
  if (!nome) return { ok: false, mensagem: "Informe o nome da forma de pagamento" };
  const tPag = str(form.get("tPag")) || "99";
  let taxas: TabelaTaxas = { grupos: [] };
  try { taxas = lerTabela(JSON.parse(str(form.get("taxas")) || "{}")); } catch { return { ok: false, mensagem: "Tabela de taxas inválida" }; }
  if (!tipoCartao(tPag)) taxas = { grupos: [] };
  const taxa = lerNumero(str(form.get("taxa"))) ?? 0;
  if (taxa < 0 || taxa >= 100) return { ok: false, mensagem: "Taxa fixa inválida" };
  const data = {
    nome, tPag, taxa, diasPrazo: Math.max(0, Math.trunc(lerNumero(str(form.get("diasPrazo"))) ?? 0)), ativa: form.get("ativa") !== "0",
    contaBancariaId: str(form.get("contaBancariaId")) || null, categoriaTaxaId: str(form.get("categoriaTaxaId")) || null,
    boletoInter: form.get("boletoInter") === "1", carteiraFornecedor: form.get("carteiraFornecedor") === "1", taxas: taxas as unknown as Prisma.InputJsonValue,
    precoAVista: form.get("precoAVista") === "1",
    permuta: form.get("permuta") === "1", categoriaPermutaId: form.get("permuta") === "1" ? str(form.get("categoriaPermutaId")) || null : null,
  };
  if (data.permuta && (data.boletoInter || data.carteiraFornecedor)) return { ok: false, mensagem: "Troca / permuta não combina com boleto nem com carteira do fornecedor: deixe só uma das opções" };
  return tentar(
    async () => {
      const dup = await prisma.formaPagamento.findFirst({ where: { nome: { equals: nome, mode: "insensitive" }, NOT: id ? { id } : undefined } });
      if (dup) throw new Error(`Já existe a forma "${dup.nome}"`);
      if (id) await prisma.formaPagamento.update({ where: { id }, data });
      else await prisma.formaPagamento.create({ data });
    },
    id ? "Forma de pagamento salva" : "Forma de pagamento cadastrada", "/financeiro/formas-pagamento", "/financeiro/formas-pagamento",
  );
}
