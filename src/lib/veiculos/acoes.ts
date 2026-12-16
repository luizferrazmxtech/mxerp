"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { exigirAcao, exigirUsuario } from "@/lib/auth/atual";
import { excluirFinanceira, salvarFinanceira, type DadosFinanceira } from "./financeiras";
import { cancelarVistoria, salvarVistoria } from "./vistorias";
import { analisarNegociacao, cancelarNegociacao, salvarNegociacao, type Decisao } from "./negociacoes";
import type { DadosNegociacao, DadosVistoria } from "./negocio";

export type Resultado = { ok: boolean; mensagem: string } | null;
const GER = ["ADMIN", "GERENTE"] as const;
const VENDE = ["ADMIN", "GERENTE", "OPERADOR", "CAIXA"] as const;
const LIMITE = 5 * 1024 * 1024;
const erro = (e: unknown) => ({ ok: false, mensagem: e instanceof Error ? e.message : String(e) });

// ---------- financeiras

export async function salvarFinanceiraAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario([...GER]);
  try {
    const d = JSON.parse(String(form.get("dados"))) as DadosFinanceira & { id?: string };
    await salvarFinanceira(d, d.id);
    revalidatePath("/veiculos/financeiras");
  } catch (e) { return erro(e); }
  redirect("/veiculos/financeiras");
}

export async function excluirFinanceiraAcao(id: string) {
  await exigirUsuario([...GER]);
  try { const r = await excluirFinanceira(id); revalidatePath("/veiculos/financeiras"); return r; } catch (e) { return erro(e); }
}

// ---------- vistorias

async function gravarFotosVistoria(id: string, form: FormData, usuarioId: string) {
  const entidade = "FOTO_VISTORIA";
  const fotos = form.getAll("fotos").filter((f): f is File => f instanceof File && f.size > 0);
  const remover = form.getAll("removerFoto").map(String);
  if (remover.length) await prisma.anexo.deleteMany({ where: { id: { in: remover }, entidade, entidadeId: id } });
  let ordem = await prisma.anexo.count({ where: { entidade, entidadeId: id } });
  if (ordem + fotos.length > 20) throw new Error("No máximo 20 fotos por vistoria");
  for (const f of fotos) {
    if (f.size > LIMITE) throw new Error(`A foto ${f.name} passa de 5 MB`);
    if (!/^image\/(jpeg|png|gif|webp)$/.test(f.type)) throw new Error(`A foto ${f.name} deve ser JPG, PNG ou GIF`);
    await prisma.anexo.create({ data: { entidade, entidadeId: id, ordem: ordem++, nome: f.name, tipo: f.type, tamanho: f.size, dados: Buffer.from(await f.arrayBuffer()), usuarioId } });
  }
  const ordemNova = String(form.get("ordemFotos") ?? "").split(",").filter(Boolean);
  for (const [i, fid] of ordemNova.entries()) await prisma.anexo.updateMany({ where: { id: fid, entidade, entidadeId: id }, data: { ordem: i } });
}

export async function salvarVistoriaAcao(_: Resultado, form: FormData): Promise<Resultado> {
  const u = await exigirUsuario([...VENDE]);
  let destino: string;
  try {
    const d = JSON.parse(String(form.get("dados"))) as DadosVistoria & { id?: string };
    const v = await salvarVistoria(d, u, d.id);
    await gravarFotosVistoria(v.id, form, u.id);
    revalidatePath("/veiculos/vistorias");
    destino = `/veiculos/vistorias/${v.id}`;
  } catch (e) { return erro(e); }
  redirect(destino);
}

export async function cancelarVistoriaAcao(id: string) {
  await exigirUsuario([...VENDE]);
  try { await cancelarVistoria(id); revalidatePath("/veiculos/vistorias"); return { ok: true, mensagem: "Vistoria cancelada" }; } catch (e) { return erro(e); }
}

// ---------- negociações

export async function salvarNegociacaoAcao(_: Resultado, form: FormData): Promise<Resultado> {
  const u = await exigirUsuario([...VENDE]);
  let destino: string;
  try {
    const d = JSON.parse(String(form.get("dados"))) as DadosNegociacao & { id?: string };
    const n = await salvarNegociacao(d, u, form.get("enviar") === "1", d.id);
    revalidatePath("/veiculos/negociacoes");
    destino = `/veiculos/negociacoes/${n.id}`;
  } catch (e) { return erro(e); }
  redirect(destino);
}

export async function analisarNegociacaoAcao(_: Resultado, form: FormData): Promise<Resultado> {
  try {
    const u = await exigirAcao("negociacao.analisar");
    const id = String(form.get("id"));
    await analisarNegociacao(id, String(form.get("decisao")) as Decisao, String(form.get("parecer") ?? ""), String(form.get("valorContraproposta") ?? ""), u);
    revalidatePath("/veiculos/negociacoes");
    revalidatePath(`/veiculos/negociacoes/${id}`);
    return { ok: true, mensagem: "Análise gravada" };
  } catch (e) { return erro(e); }
}

export async function cancelarNegociacaoAcao(id: string) {
  await exigirUsuario([...VENDE]);
  try {
    await cancelarNegociacao(id);
    revalidatePath("/veiculos/negociacoes");
    revalidatePath(`/veiculos/negociacoes/${id}`);
    return { ok: true, mensagem: "Proposta cancelada" };
  } catch (e) { return erro(e); }
}
