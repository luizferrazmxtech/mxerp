import { NextResponse } from "next/server";
import { integracaoShopee, sincronizarShopee } from "@/lib/marketplaces/shopee";
import { sincronizarEstoqueShopee } from "@/lib/marketplaces/anunciosShopee";
import { sincronizarAtendimentoShopee } from "@/lib/marketplaces/atendimentoShopee";
import { rotinaDiariaShopee } from "@/lib/marketplaces/extrasShopee";

/**
 * Chamado pelo agendador do servidor de hora em hora:
 *   curl -X POST -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/shopee/sincronizar
 * Busca os pedidos novos/alterados da Shopee, gera as vendas e baixa os repasses liberados. Depois manda o estoque
 * para os anúncios (se ligado), atualiza o atendimento (avaliações, chat, devoluções) e, uma vez por dia, roda a
 * rotina dos anúncios (análise, promoções, saúde da loja e o alerta do dia no WhatsApp). Sem loja conectada, não faz nada.
 */
export async function POST(req: Request) {
  const segredo = process.env.CRON_SECRET;
  if (!segredo || req.headers.get("authorization") !== `Bearer ${segredo}`) return NextResponse.json({ erro: "não autorizado" }, { status: 401 });
  try {
    const pedidos = await sincronizarShopee({ auto: true });
    if ("ignorado" in pedidos) return NextResponse.json(pedidos);
    const estoque = await sincronizarEstoqueShopee().catch((e) => ({ erro: e instanceof Error ? e.message : String(e) }));
    const r = await integracaoShopee();
    let analise = "em dia";
    if (!r?.ultimaAnaliseEm || r.ultimaAnaliseEm.getTime() < Date.now() - 20 * 3600_000) {
      analise = "iniciada";
      void rotinaDiariaShopee().catch((e) => console.error("Shopee: rotina diária dos anúncios falhou", e));
    }
    const atendimento = await sincronizarAtendimentoShopee().catch((e) => ({ erro: e instanceof Error ? e.message : String(e) }));
    return NextResponse.json({ pedidos, estoque, analise, atendimento });
  } catch (e) {
    return NextResponse.json({ erro: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
