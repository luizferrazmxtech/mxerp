import { NextResponse, after } from "next/server";
import { canalPorSlug } from "@/lib/marketplaces/motor/canais";
import { receberNotificacao } from "@/lib/marketplaces/motor/motor";

/**
 * Avisos (webhooks) dos marketplaces do motor. O endereço cadastrado no app leva um token secreto e, quando o
 * marketplace assina o aviso, a assinatura também é conferida. Respondemos logo e processamos em seguida: o aviso só
 * diz o que mudou, e o pedido é consultado de novo na API.
 */
export async function POST(req: Request, { params }: { params: Promise<{ canal: string; token: string }> }) {
  const { canal, token } = await params;
  const info = canalPorSlug(canal);
  if (!info) return new NextResponse(null, { status: 404 });
  const corpo = await req.text().catch(() => "");
  const cabecalhos = new Headers(req.headers);
  after(async () => {
    try {
      const r = await receberNotificacao(info.canal, token, cabecalhos, corpo);
      if (r.status !== 200) console.error(`Aviso ${info.nome}: recusado (${r.status})`);
    } catch (e) { console.error(`Aviso ${info.nome}:`, e instanceof Error ? e.message : e); }
  });
  return NextResponse.json({ code: 0, message: "success" });
}
