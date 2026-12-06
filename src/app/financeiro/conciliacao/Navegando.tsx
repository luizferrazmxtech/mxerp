"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { BarraCarregando, FaixaTopo } from "@/components/ui/BarraCarregando";
import { navegando } from "@/lib/ui/navegando";

/** Depois disso aparece o botão para abrir a tela direto (recarregando a página inteira). */
const DEMORA_MS = 20000;

/**
 * Abas, filtros, ordem, conta e busca da conciliação recarregam a tela no servidor, e a análise do extrato leva
 * alguns segundos. Antes a tela antiga ficava parada (só uma faixa fina no topo) e parecia travada: o Luiz abria a
 * aba em outra guia. Agora o clique abre na hora um painel "Abrindo Conciliados…" com a barra de progresso sobre a
 * tela (que fica apagada e sem cliques), e se passar de 20 s oferece abrir direto.
 */
export default function Navegando({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [pendente, iniciar] = useTransition();
  const [destino, setDestino] = useState<{ href: string; rotulo: string } | null>(null);
  const [demorou, setDemorou] = useState(false);
  const painel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!pendente) { setDestino(null); setDemorou(false); return; }
    const id = setTimeout(() => setDemorou(true), DEMORA_MS);
    return () => clearTimeout(id);
  }, [pendente]);

  // o painel daqui já mostra o progresso: a barra geral do sistema fica quieta enquanto ele está na tela
  useEffect(() => (pendente ? navegando.calar() : undefined), [pendente]);

  const ir = (href: string, rotulo: string) => {
    setDestino({ href, rotulo });
    setDemorou(false);
    iniciar(() => router.push(href, { scroll: false }));
    requestAnimationFrame(() => painel.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  };

  const clique = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as HTMLElement | null)?.closest("a");
    if (!a || a.target === "_blank" || a.hasAttribute("download") || !a.href) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin || (url.pathname === location.pathname && url.search === location.search)) return;
    e.preventDefault();
    const texto = (a.dataset.rotulo || a.textContent || "").replace(/\d+$/, "").trim();
    ir(url.pathname + url.search, texto && texto.length <= 40 ? texto : "a tela");
  };

  // busca (formulário GET): mesmo tratamento dos links
  const envio = (e: React.FormEvent<HTMLDivElement>) => {
    const f = e.target as HTMLFormElement;
    // só a busca (GET para uma rota); formulários de ação do servidor seguem com o React
    if (e.defaultPrevented || f.method.toLowerCase() !== "get" || !f.getAttribute("action")?.startsWith("/")) return;
    e.preventDefault();
    const q = new URLSearchParams();
    for (const [k, v] of new FormData(f)) if (typeof v === "string" && v.trim()) q.set(k, v.trim());
    const url = new URL(f.action, location.href);
    ir(`${url.pathname}${q.size ? `?${q}` : ""}`, "a busca");
  };

  return (
    <div onClickCapture={clique} onSubmitCapture={envio} className="relative">
      {pendente && <FaixaTopo />}
      {pendente && destino && (
        <div ref={painel} className="sticky top-2 z-40 mb-3" aria-live="polite">
          <BarraCarregando
            titulo={`Abrindo ${destino.rotulo}…`}
            segundos={6}
            etapas={[
              { ate: 35, texto: "Lendo o extrato e as contas…" },
              { ate: 75, texto: "Montando a lista…" },
              { ate: 101, texto: "Quase pronto…" },
            ]}
          />
          {demorou && (
            <p className="mt-1 rounded bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
              Está demorando mais que o normal.{" "}
              <button type="button" className="font-semibold underline" onClick={() => window.location.assign(destino.href)}>Abrir direto</button>
            </p>
          )}
        </div>
      )}
      <div className={pendente ? "pointer-events-none select-none opacity-50 transition-opacity" : "transition-opacity"} aria-busy={pendente}>
        {children}
      </div>
    </div>
  );
}
