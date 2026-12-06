"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "@/components/Link";
import Icone from "@/components/Icone";
import { nfceParaImprimir, type ResultadoNfce } from "./actions";

/**
 * Janela do fim da venda no PDV: mostra o cupom de conferência (não fiscal, bobina de 80 mm) e oferece
 * Voltar (Esc), Imprimir (Enter) e Imprimir NFC-e (F9). A impressão é a do navegador, numa página própria
 * dentro de um iframe, para sair só o cupom na térmica (Bematech MP-4200, Elgin i9...).
 */
export default function CupomFinal({ vendaId, numero, podeNfce, onVoltar }: { vendaId: string; numero?: number; podeNfce: boolean; onVoltar: () => void }) {
  const cupom = useRef<HTMLIFrameElement>(null);
  const nota = useRef<HTMLIFrameElement>(null);
  const [carregado, setCarregado] = useState(false);
  const [notaId, setNotaId] = useState<string | null>(null);
  const [nfce, setNfce] = useState<ResultadoNfce | null>(null);
  const [pendente, startTransition] = useTransition();
  const imprimirBotao = useRef<HTMLButtonElement>(null);

  function imprimir() {
    const w = cupom.current?.contentWindow;
    if (!carregado || !w) return;
    w.focus();
    w.print();
  }

  function imprimirNfce() {
    if (pendente) return;
    // NFC-e já carregada: imprime de novo sem voltar ao servidor
    if (notaId && nota.current?.contentWindow && nfce?.ok) { nota.current.contentWindow.focus(); nota.current.contentWindow.print(); return; }
    setNfce(null);
    startTransition(async () => {
      const r = await nfceParaImprimir(vendaId);
      setNfce(r);
      if (r.ok && r.notaId) setNotaId(r.notaId); // o onLoad do iframe abre a impressão
    });
  }

  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); onVoltar(); }
      if (e.key === "F9" && podeNfce) { e.preventDefault(); e.stopImmediatePropagation(); imprimirNfce(); }
    };
    window.addEventListener("keydown", tecla, true);
    return () => window.removeEventListener("keydown", tecla, true);
  });

  useEffect(() => { if (carregado) imprimirBotao.current?.focus(); }, [carregado]);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-3 pt-6 sm:p-4 sm:pt-10">
      <div className="cartao w-full max-w-[430px] shadow-xl">
        <div className="flex items-center border-b px-4 py-3">
          <h3 className="text-[16px]">Venda <b>{numero ?? ""}</b> concluída</h3>
          <button type="button" onClick={onVoltar} className="ml-auto text-slate-500 hover:text-black" aria-label="Fechar"><Icone nome="fechar" /></button>
        </div>
        <div className="bg-slate-100 p-3">
          <p className="mb-2 text-center text-[12px] text-slate-600">Cupom de conferência · não fiscal · bobina 80 mm</p>
          <iframe ref={cupom} src={`/pdv/cupom/${vendaId}/imprimir?embutido=1`} title="Cupom de conferência" onLoad={() => setCarregado(true)}
            className="mx-auto block h-[52vh] w-[300px] border bg-white shadow-sm" />
        </div>
        {nfce && (
          <p className={`border-t px-4 py-2 text-[13px] ${nfce.ok ? "text-emerald-700" : "text-red-700"}`}>
            {nfce.mensagem}{" "}
            {!nfce.ok && <Link href={nfce.notaId ? `/fiscal/${nfce.notaId}` : `/vendas/${vendaId}?aba=notas`} className="underline">ver detalhes</Link>}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 border-t px-4 py-3">
          <button type="button" className="btn-sec" onClick={onVoltar} title="Voltar ao PDV para a próxima venda (Esc)">
            Voltar <kbd className="ml-1 text-[10px] text-slate-400">Esc</kbd>
          </button>
          <button ref={imprimirBotao} type="button" className="btn" disabled={!carregado} onClick={imprimir} title="Imprimir o cupom de conferência (Enter)">
            <Icone nome="imprimir" size={14} /> Imprimir
          </button>
          {podeNfce && (
            <button type="button" className="btn bg-emerald-600 hover:bg-emerald-700" disabled={pendente} onClick={imprimirNfce} title="Emitir (se ainda não emitiu) e imprimir a NFC-e (F9)">
              <Icone nome="notas" size={14} /> {pendente ? "Emitindo NFC-e…" : nfce?.ok ? "Reimprimir NFC-e" : "Imprimir NFC-e"} <kbd className="ml-1 text-[10px] text-white/70">F9</kbd>
            </button>
          )}
        </div>
      </div>
      {notaId && (
        <iframe ref={nota} src={`/fiscal/${notaId}/imprimir`} title="NFC-e" aria-hidden tabIndex={-1}
          onLoad={() => { nota.current?.contentWindow?.focus(); nota.current?.contentWindow?.print(); }}
          className="pointer-events-none fixed bottom-0 right-0 h-px w-px border-0 opacity-0" />
      )}
    </div>
  );
}
