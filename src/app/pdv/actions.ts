"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import * as v from "@/lib/vendas/vendas";
import type { Pagamento } from "@/lib/financeiro/lancamentos";
import { exigirAcao, exigirUsuario } from "@/lib/auth/atual";
import { pode } from "@/lib/auth/permissoesAcao";
import { lerNumero } from "@/lib/itens/tipos";
import { abrirCaixa, caixaAberto, fecharCaixa, movimentarCaixa } from "@/lib/pdv/caixa";
import { prisma } from "@/lib/db";
import { conferirPixDaVenda, pixPagSeguroAtivo } from "@/lib/pagseguro/pagseguro";
import { pixInterAtivo, receberVendaPeloPix } from "@/lib/financeiro/pixInter";
import { lojaAtual, nomeLoja, MSG_SEM_BALCAO } from "@/lib/empresa/atual";
import { emitirNotaVenda } from "@/lib/fiscal/emissao";

/**
 * Confere a empresa antes de mexer no caixa: a loja atual precisa fazer venda balcão e, quando a tela mandou a
 * empresa que mostrava (empresaId), ela tem que ser a mesma (o operador pode ter trocado de empresa em outra aba).
 */
async function conferirEmpresa(empresaId?: string | null): Promise<string | null> {
  const loja = await lojaAtual();
  if (loja && !loja.vendaBalcao) return MSG_SEM_BALCAO;
  if (empresaId && loja && empresaId !== loja.id) return `A empresa mudou para ${nomeLoja(loja)} depois que esta tela abriu. Recarregue a página e confira a empresa.`;
  return null;
}

const num = (x: FormDataEntryValue | null) => lerNumero(String(x ?? "")) ?? NaN;
const msg = (e: unknown, padrao: string) => (e instanceof Error && !(e as { code?: string }).code ? e.message : padrao);

export type ResultadoSimples = { ok: boolean; mensagem: string; vendaId?: string; numero?: number } | null;

/** PDV: recebe o carrinho inteiro e fecha a venda. */
export async function fecharBalcao(dados: {
  clienteId?: string;
  itens: { produtoId: string; quantidade: number; valorUnit: number }[];
  pagamentos: Pagamento[];
  desconto?: number;
  /** PIX do PagSeguro ou do Inter já pago (QR mostrado no caixa) */
  cobrancaPixId?: string;
  /** empresa que o PDV mostrava ao vender */
  empresaId?: string;
}): Promise<ResultadoSimples> {
  const u = await exigirUsuario();
  try {
    const erroEmpresa = await conferirEmpresa(dados.empresaId);
    if (erroEmpresa) return { ok: false, mensagem: erroEmpresa };
    const caixa = await caixaAberto(u.id);
    if (!caixa) return { ok: false, mensagem: "Abra o caixa antes de vender" };
    const { cobrancaPixId, ...venda0 } = dados;
    delete venda0.empresaId;
    // PIX do PagSeguro: a venda só fecha com a cobrança paga, no mesmo valor
    const formasPix = (await prisma.formaPagamento.findMany({ where: { pagseguro: true, tPag: "17", id: { in: dados.pagamentos.map((p) => p.formaPagamentoId) } }, select: { id: true } })).map((f) => f.id);
    const valorPix = dados.pagamentos.filter((p) => formasPix.includes(p.formaPagamentoId)).reduce((s, p) => s + p.valor, 0);
    if (valorPix > 0 && (await pixPagSeguroAtivo())) {
      if (!cobrancaPixId) return { ok: false, mensagem: "Mostre o QR do PIX ao cliente e espere o pagamento" };
      await conferirPixDaVenda(cobrancaPixId, valorPix, "PAGSEGURO");
    }
    // PIX do Banco Inter (formas PIX que não são do PagSeguro): idem, e a conta já fica recebida na conta do Inter
    const inter = await pixInterAtivo();
    const formasInter = inter ? (await prisma.formaPagamento.findMany({ where: { pagseguro: false, tPag: "17", id: { in: dados.pagamentos.map((p) => p.formaPagamentoId) } }, select: { id: true } })).map((f) => f.id) : [];
    const valorInter = dados.pagamentos.filter((p) => formasInter.includes(p.formaPagamentoId)).reduce((s, p) => s + p.valor, 0);
    if (valorInter > 0) {
      if (!cobrancaPixId) return { ok: false, mensagem: "Mostre o QR do PIX ao cliente e espere o pagamento" };
      await conferirPixDaVenda(cobrancaPixId, valorInter, "INTER");
    }
    if ((dados.desconto ?? 0) > 0 && !(await pode(u.papel, "pdv.desconto"))) return { ok: false, mensagem: "Sem permissão para dar desconto no PDV. Fale com o gerente." };
    const venda = await v.vendaBalcao({ ...venda0, usuarioId: u.id, caixaId: caixa.id });
    if (cobrancaPixId && valorPix > 0) await prisma.cobrancaPix.update({ where: { id: cobrancaPixId }, data: { vendaId: venda.id } });
    if (cobrancaPixId && valorInter > 0) await receberVendaPeloPix(cobrancaPixId, venda.id, formasInter);
    revalidatePath("/vendas");
    return { ok: true, mensagem: `Venda ${venda.numero} concluída.`, vendaId: venda.id, numero: venda.numero };
  } catch (e) {
    return { ok: false, mensagem: msg(e, "Erro ao fechar a venda") };
  }
}

export async function abrirCaixaAcao(_: ResultadoSimples, form: FormData): Promise<ResultadoSimples> {
  const u = await exigirUsuario();
  try {
    const erroEmpresa = await conferirEmpresa(String(form.get("empresaId") || "") || null);
    if (erroEmpresa) return { ok: false, mensagem: erroEmpresa };
    if (form.get("empresaId") && form.get("confirmaEmpresa") !== "on") return { ok: false, mensagem: "Confirme a empresa do caixa antes de abrir" };
    await abrirCaixa(u.id, num(form.get("valor") || "0"), form.get("recebimento") === "on");
  } catch (e) {
    return { ok: false, mensagem: msg(e, "Erro ao abrir o caixa") };
  }
  revalidatePath("/pdv");
  const volta = String(form.get("voltar") || "");
  redirect(volta.startsWith("/") && !volta.startsWith("//") ? volta : "/pdv");
}

export async function fecharCaixaAcao(_: ResultadoSimples, form: FormData): Promise<ResultadoSimples> {
  const u = await exigirUsuario();
  const caixaId = String(form.get("caixaId"));
  // conferência por forma: campos "contado:<forma>"
  const contado: Record<string, number> = {};
  for (const [k, val] of form.entries()) if (k.startsWith("contado:")) contado[k.slice(8)] = num(val || "0");
  try {
    await fecharCaixa(caixaId, u.id, Object.keys(contado).length ? contado : num(form.get("valor") || "0"), String(form.get("observacao") || ""),
      { lancarDiferenca: form.get("lancar") === "on" });
  } catch (e) {
    return { ok: false, mensagem: msg(e, "Erro ao fechar o caixa") };
  }
  revalidatePath("/pdv");
  revalidatePath("/vendas/caixas");
  redirect(`/vendas/caixas/${caixaId}?fechado=1`);
}

export async function movimentarCaixaAcao(_: ResultadoSimples, form: FormData): Promise<ResultadoSimples> {
  const u = await exigirAcao("pdv.sangria");
  const tipo = form.get("tipo") === "SUPRIMENTO" ? "SUPRIMENTO" : "SANGRIA";
  try {
    const erroEmpresa = await conferirEmpresa(String(form.get("empresaId") || "") || null);
    if (erroEmpresa) return { ok: false, mensagem: erroEmpresa };
    const caixa = await caixaAberto(u.id);
    if (!caixa) return { ok: false, mensagem: "Abra o caixa antes" };
    await movimentarCaixa(caixa.id, u.id, { tipo, valor: num(form.get("valor")), motivo: String(form.get("motivo") || ""), contaId: String(form.get("contaId") || "") || null });
  } catch (e) {
    return { ok: false, mensagem: msg(e, tipo === "SANGRIA" ? "Erro ao registrar a sangria" : "Erro ao registrar o reforço") };
  }
  revalidatePath("/pdv");
  const volta = String(form.get("voltar") || "");
  redirect(volta.startsWith("/") && !volta.startsWith("//") ? volta : "/pdv");
}

export type ResultadoNfce = { ok: boolean; mensagem: string; notaId?: string };

/**
 * Fim da venda no PDV, botão "Imprimir NFC-e": devolve a NFC-e autorizada da venda para imprimir;
 * se ainda não tem, emite agora (mesmas regras da tela da venda).
 */
export async function nfceParaImprimir(vendaId: string): Promise<ResultadoNfce> {
  await exigirUsuario(["ADMIN", "GERENTE", "OPERADOR", "CAIXA"]);
  try {
    // findFirst passa pelo filtro de empresa: venda de outra empresa não é achada
    const venda = await prisma.venda.findFirst({ where: { id: vendaId }, select: { id: true } });
    if (!venda) return { ok: false, mensagem: "Venda não encontrada nesta empresa" };
    const ja = await prisma.notaFiscal.findFirst({ where: { origemTipo: "VENDA", origemId: vendaId, modelo: "NFCE", status: "AUTORIZADA" }, select: { id: true, numero: true } });
    if (ja) return { ok: true, mensagem: `NFC-e ${ja.numero} já autorizada.`, notaId: ja.id };
    const n = await emitirNotaVenda(vendaId, 65);
    revalidatePath(`/vendas/${vendaId}`);
    revalidatePath("/vendas/balcao");
    return n.status === "AUTORIZADA"
      ? { ok: true, mensagem: `NFC-e ${n.numero} autorizada.`, notaId: n.id }
      : { ok: false, mensagem: `NFC-e ${n.numero} ${n.status.toLowerCase()}: ${n.motivo ?? ""}`, notaId: n.id };
  } catch (e) {
    revalidatePath(`/vendas/${vendaId}`);
    return { ok: false, mensagem: e instanceof Error ? e.message : "Erro ao emitir a NFC-e" };
  }
}
