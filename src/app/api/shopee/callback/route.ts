import { NextResponse } from "next/server";
import { exigirUsuario } from "@/lib/auth/atual";
import { conectarShopee } from "@/lib/marketplaces/shopee";

/** Volta da autorização da Shopee (?code=…&shop_id=…) quando a URL de redirecionamento aponta para o próprio ERP. */
export async function GET(req: Request) {
  await exigirUsuario(["ADMIN"]);
  const url = new URL(req.url);
  const tela = new URL("/marketplaces/shopee", url);
  try {
    const c = await conectarShopee(url.toString());
    tela.searchParams.set("ok", `Loja ${c.shopNome} conectada`);
  } catch (e) {
    tela.searchParams.set("erro", e instanceof Error ? e.message : String(e));
  }
  return NextResponse.redirect(tela);
}
