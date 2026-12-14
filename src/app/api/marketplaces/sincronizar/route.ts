import { NextResponse } from "next/server";
import { sincronizarEstoque } from "@/lib/marketplaces/motor/anuncios";
import { sincronizarAtendimento } from "@/lib/marketplaces/motor/atendimento";
import { rotinaDiaria } from "@/lib/marketplaces/motor/extras";
import { canaisConectados, info, integracao, sincronizar } from "@/lib/marketplaces/motor/motor";

const msg = (e: unknown) => ({ erro: e instanceof Error ? e.message : String(e) });

/**
 * Chamado pelo agendador do servidor de hora em hora:
 *   curl -X POST -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/marketplaces/sincronizar
 * Para cada marketplace do motor que estiver conectado (TikTok Shop e os próximos): busca os pedidos novos/alterados,
 * gera as vendas e baixa os repasses; manda o estoque (se ligado); atualiza o atendimento; e uma vez por dia roda a
 * rotina dos anúncios (análise, promoções e alerta no WhatsApp). Um marketplace com erro não atrapalha os outros.
 */
export async function POST(req: Request) {
  const segredo = process.env.CRON_SECRET;
  if (!segredo || req.headers.get("authorization") !== `Bearer ${segredo}`) return NextResponse.json({ erro: "não autorizado" }, { status: 401 });
  const saida: Record<string, unknown> = {};
  for (const canal of await canaisConectados()) {
    try {
      const pedidos = await sincronizar(canal, { auto: true });
      if ("ignorado" in pedidos) { saida[canal] = pedidos; continue; }
      const estoque = await sincronizarEstoque(canal).catch(msg);
      const r = await integracao(canal);
      let analise = "em dia";
      if (!r?.ultimaAnaliseEm || r.ultimaAnaliseEm.getTime() < Date.now() - 20 * 3600_000) {
        analise = "iniciada";
        void rotinaDiaria(canal).catch((e) => console.error(`${info(canal).nome}: rotina diária dos anúncios falhou`, e));
      }
      const atendimento = await sincronizarAtendimento(canal).catch(msg);
      saida[canal] = { pedidos, estoque, analise, atendimento };
    } catch (e) {
      saida[canal] = msg(e);
    }
  }
  return NextResponse.json(saida);
}
