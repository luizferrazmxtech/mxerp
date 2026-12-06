"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { BarraCarregando, FaixaTopo } from "@/components/ui/BarraCarregando";
import { navegando } from "@/lib/ui/navegando";

/** Navegação mais rápida que isto não chega a mostrar a faixa (não pisca a cada clique). */
const ESPERA_MS = 120;
/** Passou disto, a faixa fina não basta: aparece a barra de progresso com texto, para a tela não parecer travada. */
const DEMORA_MS = 700;

/**
 * Progresso enquanto a próxima tela é montada: o clique num link dá sinal na hora, em vez de a tela parecer parada
 * até o servidor responder. Primeiro a faixa fina no topo; se a tela demorar (relatório grande, análise do
 * extrato), entra a barra de progresso com o tempo passando. O estado vem do próprio roteador (useLinkStatus, em
 * components/Link).
 */
export default function ProgressoNavegacao() {
  const pendente = useSyncExternalStore(navegando.assinar, navegando.agora, () => false);
  const [fase, setFase] = useState<0 | 1 | 2>(0);
  useEffect(() => {
    if (!pendente) { setFase(0); return; }
    const a = setTimeout(() => setFase(1), ESPERA_MS);
    const b = setTimeout(() => setFase(2), DEMORA_MS);
    return () => { clearTimeout(a); clearTimeout(b); };
  }, [pendente]);
  if (!fase) return null;
  return (
    <>
      <FaixaTopo />
      {fase === 2 && (
        <div className="pointer-events-none fixed inset-x-0 top-3 z-[60] flex justify-center px-3 no-print" aria-live="polite">
          <div className="w-full max-w-md shadow-lg">
            <BarraCarregando
              titulo="Carregando dados…"
              segundos={6}
              etapas={[
                { ate: 40, texto: "Buscando os dados…" },
                { ate: 80, texto: "Montando a tela…" },
                { ate: 101, texto: "Quase pronto…" },
              ]}
            />
          </div>
        </div>
      )}
    </>
  );
}
