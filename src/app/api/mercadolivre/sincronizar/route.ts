import { NextResponse } from "next/server";
import { integracaoML, sincronizarMercadoLivre } from "@/lib/marketplaces/mercadolivre";
import { sincronizarEstoqueML } from "@/lib/marketplaces/anunciosML";
import { sincronizarAtendimentoML } from "@/lib/marketplaces/atendimentoML";
import { rotinaDiariaML } from "@/lib/marketplaces/extrasML";

/**
 * Chamado pelo agendador do servidor de hora em hora:
 *   curl -X POST -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/mercadolivre/sincronizar
 * Busca os pedidos novos/alterados do Mercado Livre, gera as vendas e baixa o que o Mercado Pago liberou.
 * Depois manda o estoque para os anúncios (se ligado), atualiza o atendimento (perguntas, mensagens, reclamações) e,
 * uma vez por dia, roda a rotina dos anúncios (Ads, análise, promoções, reputação e o alerta do dia no WhatsApp). Sem conta conectada (ou com a busca automática desligada na tela), não faz nada.
 */
export async function POST(req: Request) {
  const segredo = process.env.CRON_SECRET;
  if (!segredo || req.headers.get("authorization") !== `Bearer ${segredo}`) return NextResponse.json({ erro: "não autorizado" }, { status: 401 });
  try {
    const pedidos = await sincronizarMercadoLivre({ auto: true });
    if ("ignorado" in pedidos) return NextResponse.json(pedidos);
    const estoque = await sincronizarEstoqueML().catch((e) => ({ erro: e instanceof Error ? e.message : String(e) }));
    const r = await integracaoML();
    // uma vez por dia; roda solta (pode levar minutos com muitos anúncios) para não segurar as outras rotinas do agendador
    let analise = "em dia";
    if (!r?.ultimaAnaliseEm || r.ultimaAnaliseEm.getTime() < Date.now() - 20 * 3600_000) {
      analise = "iniciada";
      void rotinaDiariaML().catch((e) => console.error("Mercado Livre: rotina diária dos anúncios falhou", e));
    }
    // perguntas, mensagens pós-venda e reclamações (avisa no WhatsApp o que for novo)
    const atendimento = await sincronizarAtendimentoML().catch((e) => ({ erro: e instanceof Error ? e.message : String(e) }));
    return NextResponse.json({ pedidos, estoque, analise, atendimento });
  } catch (e) {
    return NextResponse.json({ erro: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
