import { NextResponse } from "next/server";
import { buscarEstoque } from "@/lib/estoque/consultas";
import { temParAVista } from "@/lib/itens/precoForma";
import { doisPrecos, precosDosProdutos, tabelasDaForma, tabelasDeUso } from "@/lib/veiculos/precos";

/** Busca do PDV. Empresa com tabela de valor à vista/parcelado recebe os dois preços de cada produto. */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams.get("q") ?? "";
  if (q.trim().length < 2) return NextResponse.json([]);
  const linhas = await buscarEstoque(q, 15);
  if (!linhas.length || !temParAVista(await tabelasDaForma())) return NextResponse.json(linhas);
  const uso = await tabelasDeUso();
  const precos = await precosDosProdutos(linhas.map((l) => l.id), uso);
  return NextResponse.json(linhas.map((l) => {
    const p = doisPrecos(l.precoVenda, precos.get(l.id), uso);
    return { ...l, precoAVista: p.avista, precoParcelado: p.parcelado };
  }));
}
