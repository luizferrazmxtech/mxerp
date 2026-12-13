import { NextResponse } from "next/server";
import { exigirUsuario } from "@/lib/auth/atual";
import { canalPorSlug } from "@/lib/marketplaces/motor/canais";
import { conectar } from "@/lib/marketplaces/motor/motor";

/** Volta da autorização do marketplace (?code=…&state=…) quando a URL de redirecionamento do app aponta para o próprio ERP. */
export async function GET(req: Request, { params }: { params: Promise<{ canal: string }> }) {
  await exigirUsuario(["ADMIN"]);
  const info = canalPorSlug((await params).canal);
  const url = new URL(req.url);
  if (!info) return NextResponse.redirect(new URL("/marketplaces", url));
  const tela = new URL(`/marketplaces/${info.slug}`, url);
  try {
    const c = await conectar(info.canal, url.toString());
    tela.searchParams.set("ok", `Loja ${c.contaNome ?? c.contaId} conectada`);
  } catch (e) {
    tela.searchParams.set("erro", e instanceof Error ? e.message : String(e));
  }
  return NextResponse.redirect(tela);
}
