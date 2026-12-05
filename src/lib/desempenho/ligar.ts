import diagnostics from "node:diagnostics_channel";
import type { IncomingMessage, ServerResponse } from "node:http";
import { empresaDoCookie, estado, registrar, registrarTravada, rotaDe, tipoDe } from "./medidor";

/**
 * Liga o medidor (uma vez, quando o servidor sobe). Usa os canais de diagnóstico do próprio Node: só observa cada
 * pedido chegar e terminar, não fica no caminho dele. Qualquer erro aqui é engolido: medir nunca derruba um pedido.
 */
export function ligarMedidor() {
  const g = globalThis as unknown as { __mxMedidorLigado?: boolean };
  if (g.__mxMedidorLigado) return;
  g.__mxMedidorLigado = true;

  const inicio = new WeakMap<IncomingMessage, number>();
  diagnostics.subscribe("http.server.request.start", (m) => {
    try { inicio.set((m as { request: IncomingMessage }).request, performance.now()); } catch { /* medir nunca atrapalha */ }
  });
  diagnostics.subscribe("http.server.response.finish", (m) => {
    try {
      const { request, response } = m as { request: IncomingMessage; response: ServerResponse };
      const t0 = inicio.get(request);
      if (t0 === undefined) return;
      const rota = rotaDe(request.url ?? "/");
      if (!rota) return;
      registrar(estado(), {
        rota, ms: performance.now() - t0, status: response.statusCode,
        tipo: tipoDe(request.method ?? "GET", rota, request.headers),
        empresa: empresaDoCookie(request.headers.cookie),
      });
    } catch { /* medir nunca atrapalha */ }
  });

  // Servidor parado: um relógio de 50 em 50 ms. Se ele atrasa, é porque uma tarefa segurou a fila (e todos os usuários).
  // A primeira batida só marca o começo: a subida do sistema (carregar o programa) não conta como parada.
  const PASSO = 50;
  let antes = 0;
  const relogio = setInterval(() => {
    const agora = performance.now();
    const atraso = antes ? agora - antes - PASSO : 0;
    antes = agora;
    if (atraso > 0) { try { registrarTravada(estado(), atraso); } catch { /* idem */ } }
  }, PASSO);
  relogio.unref();
}
