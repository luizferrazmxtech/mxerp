import { NextResponse, after } from "next/server";
import { receberNotificacaoShopee } from "@/lib/marketplaces/shopee";

/**
 * Avisos (push) da Shopee: o endereço cadastrado no app leva um token secreto. A Shopee espera resposta rápida e vazia:
 * respondemos logo e processamos em seguida. O aviso só serve para saber qual pedido mudou; ele é consultado de novo na API.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let corpo: { code?: number; shop_id?: number | string; data?: { ordersn?: string; order_sn?: string } };
  try { corpo = await req.json(); } catch { return new NextResponse(null, { status: 204 }); }
  after(async () => {
    try { await receberNotificacaoShopee(token, corpo); } catch (e) { console.error("Notificação da Shopee:", e instanceof Error ? e.message : e); }
  });
  return new NextResponse(null, { status: 204 });
}
