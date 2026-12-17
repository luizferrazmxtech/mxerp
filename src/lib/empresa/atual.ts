import { cache } from "react";
import { cookies } from "next/headers";
import type { Empresa } from "@prisma/client";
import { prisma } from "@/lib/db";
import { usuarioAtual } from "@/lib/auth/atual";
import { COOKIE_LOJA, empresasRestritas, escolherLoja, lojasPermitidas } from "./loja";

/** Empresa sem a imagem do logo (que só o DANFE e os impressos precisam). */
export type EmpresaLoja = Omit<Empresa, "logo">;

/** Lojas (empresas) que o usuário logado pode usar, na ordem de cadastro. Uma leitura por tela (menu, empresa atual e a tela pediam cada um a sua). */
export const lojasDoUsuario = cache(async (): Promise<EmpresaLoja[]> => {
  const u = await usuarioAtual();
  if (!u) return [];
  const todas = await prisma.empresa.findMany({ orderBy: { createdAt: "asc" }, omit: { logo: true } });
  const ids = new Set(lojasPermitidas(todas, u.lojas ?? []).map((e) => e.id));
  return todas.filter((e) => ids.has(e.id));
});

/** Empresa da loja atual (a do cookie, se permitida; senão a primeira). null se nenhuma empresa foi cadastrada. */
export async function lojaAtual(): Promise<EmpresaLoja | null> {
  const lojas = await lojasDoUsuario();
  const id = escolherLoja(lojas, (await cookies()).get(COOKIE_LOJA)?.value);
  return lojas.find((e) => e.id === id) ?? null;
}

/** Empresa dona de um documento; sem loja gravada, a loja atual (ou a primeira cadastrada). */
export async function empresaDoDocumento(empresaId: string | null | undefined): Promise<Empresa | null> {
  if (empresaId) {
    const e = await prisma.empresa.findUnique({ where: { id: empresaId } });
    if (e) return e;
  }
  try {
    const atual = await lojaAtual();
    if (atual) return prisma.empresa.findUnique({ where: { id: atual.id } });
  } catch { /* fora de uma requisição (agendador) */ }
  return prisma.empresa.findFirst({ orderBy: { createdAt: "asc" } });
}

export const nomeLoja = (e: { nomeFantasia: string | null; razaoSocial: string }) => e.nomeFantasia || e.razaoSocial;

/** A loja atual faz venda balcão (PDV/caixas)? Sem empresa cadastrada, sim. */
export async function balcaoLiberado(): Promise<boolean> {
  return (await lojaAtual())?.vendaBalcao ?? true;
}

export const MSG_SEM_BALCAO = "Esta empresa não faz venda balcão. Troque para a empresa certa no topo do menu.";

/**
 * Empresas do usuário limitado a parte delas (Usuários › Empresas); null = entra em todas. Para telas que listam as
 * próprias empresas (Empresas), que não passam pelo filtro da loja.
 */
export const empresasDoUsuarioRestrito = cache(async (): Promise<string[] | null> => {
  const u = await usuarioAtual();
  if (!u) return [];
  const todas = await prisma.empresa.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, ativa: true } });
  return empresasRestritas(todas, u.lojas ?? []);
});
