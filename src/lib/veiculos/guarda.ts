import { redirect } from "next/navigation";
import { lojaAtual } from "@/lib/empresa/atual";
import { SEGMENTO_VEICULOS } from "./tipos";

/** Telas do segmento loja de veículos: em empresa de outro segmento, volta para a lista de produtos. */
export async function exigirLojaDeVeiculos() {
  const loja = await lojaAtual();
  if (loja && loja.segmento !== SEGMENTO_VEICULOS) redirect("/produtos");
  return loja;
}
