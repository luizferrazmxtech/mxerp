import type { PapelUsuario } from "@prisma/client";

const PAPEIS: PapelUsuario[] = ["ADMIN", "GERENTE", "OPERADOR", "TECNICO", "CAIXA"];

/** Usuario.papelPorLoja lido com segurança: só empresas com um papel válido. */
export function lerPapelPorLoja(v: unknown): Record<string, PapelUsuario> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, p]) => PAPEIS.includes(p as PapelUsuario))) as Record<string, PapelUsuario>;
}

/** Papel do usuário na empresa (o papel geral quando a empresa não tem um próprio). */
export const papelNaLoja = (papel: PapelUsuario, papelPorLoja: unknown, lojaId: string | null | undefined): PapelUsuario =>
  (lojaId && lerPapelPorLoja(papelPorLoja)[lojaId]) || papel;

/**
 * Usuário com o papel da empresa selecionada (cookie mxerp_loja). O papel geral fica em `papelGeral` (Usuários
 * mostra e altera esse). Sem papel por empresa, devolve o mesmo objeto.
 */
export async function comPapelDaLoja<U extends { papel: PapelUsuario; papelPorLoja?: unknown; lojas: string[] }>(u: U, cookieLoja: string | null | undefined): Promise<U & { papelGeral: PapelUsuario }> {
  const mapa = lerPapelPorLoja(u.papelPorLoja);
  if (!Object.keys(mapa).length) return { ...u, papelGeral: u.papel };
  const { lojaEfetivaDoUsuario } = await import("@/lib/empresa/loja");
  const loja = await lojaEfetivaDoUsuario(u.lojas, cookieLoja);
  return { ...u, papel: papelNaLoja(u.papel, mapa, loja), papelGeral: u.papel };
}
