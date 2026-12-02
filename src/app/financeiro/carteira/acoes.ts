"use server";

import { revalidatePath } from "next/cache";
import { exigirUsuario } from "@/lib/auth/atual";
import { parseDia } from "@/lib/datas";
import { criarCreditoFornecedor, desfazerFechamento, parcelarCarteira, passarParaCarteira } from "@/lib/compras/carteira";
import type { Resultado } from "@/components/financeiro/FormAcao";

const GER = ["ADMIN", "GERENTE"] as const;
const str = (x: FormDataEntryValue | null) => String(x ?? "").trim();
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const CAMINHO = "/financeiro/carteira";

async function tentar(fn: () => Promise<string>): Promise<Resultado> {
  try {
    const mensagem = await fn();
    revalidatePath(CAMINHO);
    revalidatePath("/financeiro/fluxo");
    return { ok: true, mensagem };
  } catch (e) {
    return { ok: false, mensagem: e instanceof Error ? e.message : String(e) };
  }
}

export async function parcelarCarteiraAcao(_: Resultado, form: FormData): Promise<Resultado> {
  const u = await exigirUsuario([...GER]);
  return tentar(async () => {
    const compraIds = form.getAll("compraIds").map((x) => String(x)).filter(Boolean);
    if (!compraIds.length) throw new Error("Marque ao menos uma compra");
    const r = await parcelarCarteira({
      fornecedorId: str(form.get("fornecedorId")), compraIds, parcelas: Number(str(form.get("parcelas"))),
      primeiroVencimento: parseDia(str(form.get("primeiroVencimento"))), formaPagamentoId: str(form.get("formaPagamentoId")) || null,
    }, u);
    return `${r.quantidade} compra(s) juntadas: ${brl(r.total)} em ${r.fechamento.parcelas}x nas contas a pagar`;
  });
}

export async function desfazerFechamentoAcao(id: string) {
  await exigirUsuario([...GER]);
  const r = await tentar(async () => { const x = await desfazerFechamento(id); return `Parcelamento desfeito (${x.parcelas} parcela(s) excluída(s)); as compras voltaram para a carteira`; });
  return r!;
}

export async function passarParaCarteiraAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario([...GER]);
  return tentar(async () => {
    const r = await passarParaCarteira(str(form.get("fornecedorId")), parseDia(str(form.get("de"))), parseDia(str(form.get("ate"))));
    if (!r.passadas && !r.puladas.length) return "Nenhuma compra com contas a pagar em aberto no período";
    return `${r.passadas} compra(s) passaram para a carteira (${brl(r.valor)})${r.puladas.length ? `. Ficaram de fora (conta paga, conciliada ou com boleto): nº ${r.puladas.join(", ")}` : ""}`;
  });
}

export async function criarCreditoAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario([...GER]);
  return tentar(async () => {
    const r = await criarCreditoFornecedor(str(form.get("fornecedorId")));
    return `Conta "${r.conta}" pronta${r.criadas.length ? `; formas criadas: ${r.criadas.join(", ")}` : " (as formas já existiam)"}`;
  });
}
