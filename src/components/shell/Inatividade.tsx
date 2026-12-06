"use client";

import { useEffect, useRef, useState } from "react";
import { encerrarSessaoAtual } from "@/app/login/actions";

/**
 * Saída por inatividade (1 hora sem uso, como no servidor: src/lib/auth/sessao.ts INATIVIDADE_MS).
 * - Mexer na tela (teclado, clique, rolagem, toque, mouse) conta como uso. As abas do sistema dividem a mesma
 *   marca de uso (localStorage): trabalhar numa aba não derruba as outras.
 * - Enquanto a pessoa mexe sem trocar de tela (um formulário longo), a tela avisa o servidor no máximo 1 vez por minuto.
 * - Faltando 2 minutos aparece o aviso com a contagem e o botão Continuar. No fim, a sessão é encerrada e a tela de
 *   login abre inteira, com o motivo.
 */
const LIMITE_MS = 60 * 60_000;
const AVISO_MS = 2 * 60_000;
const PING_MS = 60_000;
const CHAVE = "mxerp:ultimo-uso";

const lerMarca = () => { try { return Number(localStorage.getItem(CHAVE)) || 0; } catch { return 0; } };
const gravarMarca = (t: number) => { try { localStorage.setItem(CHAVE, String(t)); } catch {} };

export default function Inatividade() {
  const ultimoUso = useRef(Date.now());
  const ultimoPing = useRef(Date.now());
  const gravadoEm = useRef(0);
  const saindo = useRef(false);
  const avisoAberto = useRef(false);
  const continuar = useRef<() => void>(() => {});
  const [restante, setRestante] = useState<number | null>(null);

  useEffect(() => {
    gravarMarca(Date.now());
    const irParaLogin = async (encerrar: boolean) => {
      if (saindo.current) return;
      saindo.current = true;
      if (encerrar) await encerrarSessaoAtual().catch(() => {}); // a sessão pode já ter caído no servidor
      const voltar = window.location.pathname + window.location.search;
      window.location.replace(`/login?motivo=inatividade&voltar=${encodeURIComponent(voltar)}`);
    };
    const ping = () => {
      ultimoPing.current = Date.now();
      fetch("/api/sessao/ativo", { method: "POST", cache: "no-store" })
        .then((r) => { if (r.status === 401) irParaLogin(false); })
        .catch(() => {}); // sem rede: tenta de novo no próximo uso
    };
    const usou = () => {
      if (avisoAberto.current || saindo.current) return; // com o aviso na tela, só o botão Continuar conta
      const agora = Date.now();
      ultimoUso.current = agora;
      if (agora - gravadoEm.current > 5_000) { gravadoEm.current = agora; gravarMarca(agora); }
      if (agora - ultimoPing.current > PING_MS) ping();
    };
    const eventos = ["keydown", "pointerdown", "wheel", "scroll", "touchstart", "mousemove"] as const;
    for (const e of eventos) window.addEventListener(e, usou, { passive: true, capture: true });
    const relogio = setInterval(() => {
      const ultima = Math.max(ultimoUso.current, lerMarca());
      const falta = LIMITE_MS - (Date.now() - ultima);
      if (falta <= 0) { irParaLogin(true); return; }
      const aviso = falta <= AVISO_MS;
      avisoAberto.current = aviso;
      setRestante(aviso ? Math.ceil(falta / 1000) : null);
    }, 1000);
    continuar.current = () => {
      avisoAberto.current = false;
      setRestante(null);
      usou();
      ping();
    };
    return () => {
      for (const e of eventos) window.removeEventListener(e, usou, { capture: true });
      clearInterval(relogio);
    };
  }, []);

  if (restante == null) return null;
  const mm = Math.floor(restante / 60), ss = String(restante % 60).padStart(2, "0");
  return (
    <div className="no-print fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/50 p-4" role="alertdialog" aria-modal="true" aria-labelledby="aviso-inatividade">
      <div className="cartao w-full max-w-sm space-y-4 p-6 text-center shadow-xl">
        <h2 id="aviso-inatividade" className="text-[18px] font-semibold text-slate-800">Você ainda está aí?</h2>
        <p className="text-[14px] text-slate-600">Por segurança, o sistema desconecta depois de 1 hora sem uso.</p>
        <p className="text-[32px] font-semibold tabular-nums text-red-600">{mm}:{ss}</p>
        <div className="flex gap-2">
          <button type="button" className="btn-sec flex-1" onClick={async () => { saindo.current = true; await encerrarSessaoAtual().catch(() => {}); window.location.replace("/login"); }}>Sair agora</button>
          <button type="button" className="btn-marca flex-1" autoFocus onClick={() => continuar.current()}>Continuar</button>
        </div>
      </div>
    </div>
  );
}
