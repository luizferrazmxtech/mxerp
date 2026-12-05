"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { FaixaTopo } from "@/components/ui/BarraCarregando";
import { navegando } from "@/lib/ui/navegando";

/** Navegação mais rápida que isto não chega a mostrar a faixa (não pisca a cada clique). */
const ESPERA_MS = 120;

/**
 * Faixa fina no topo enquanto a próxima tela é montada: o clique num link dá sinal na hora, em vez de a tela
 * parecer parada até o servidor responder. O estado vem do próprio roteador (useLinkStatus, em components/Link).
 */
export default function ProgressoNavegacao() {
  const pendente = useSyncExternalStore(navegando.assinar, navegando.agora, () => false);
  const [visivel, setVisivel] = useState(false);
  useEffect(() => {
    if (!pendente) { setVisivel(false); return; }
    const id = setTimeout(() => setVisivel(true), ESPERA_MS);
    return () => clearTimeout(id);
  }, [pendente]);
  return visivel ? <FaixaTopo /> : null;
}
