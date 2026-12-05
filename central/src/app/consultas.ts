"use server";
import { exigirAdmin } from "@/lib/auth";
import { buscarCnpj, type DadosCnpj } from "@/lib/consultaCnpj";

/** Busca por CNPJ do formulário de cliente (roda no servidor: as bases públicas não aceitam chamada do navegador). */
export async function consultarCnpj(cnpj: string): Promise<{ ok: true; dados: DadosCnpj } | { ok: false; mensagem: string }> {
  await exigirAdmin();
  try { return { ok: true, dados: await buscarCnpj(cnpj) }; }
  catch (e) { return { ok: false, mensagem: e instanceof Error ? e.message : String(e) }; }
}
