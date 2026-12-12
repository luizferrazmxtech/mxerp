"use client";

import { useFormAcao } from "@/components/ui/useFormAcao";
import type { Resultado } from "@/lib/marketplaces/acoes";

/** Formulário curto (campos + botão) de uma ação dos marketplaces, com a resposta ao lado. */
export default function BotaoForm({ acao, campos = {}, rotulo, secundario, perigo, confirmar, children, className = "flex flex-wrap items-center gap-2" }: {
  acao: (r: Resultado, f: FormData) => Promise<Resultado>; campos?: Record<string, string>; rotulo: string; secundario?: boolean; perigo?: boolean;
  /** pergunta antes de enviar (ações que mudam preço, devolvem venda, entram em promoção) */
  confirmar?: string; children?: React.ReactNode; className?: string;
}) {
  const [r, , pendente, formAct] = useFormAcao<Resultado>(acao, null);
  return (
    <form ref={formAct.ref} onSubmit={(e) => { if (confirmar && !window.confirm(confirmar)) { e.preventDefault(); return; } formAct.onSubmit(e); }} className={className}>
      {Object.entries(campos).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children}
      <button className={`${secundario ? "btn-sec" : "btn"} h-8 text-[12px]`} style={perigo ? { background: "#dc2626", color: "#fff" } : undefined} disabled={pendente}>{pendente ? "Aguarde…" : rotulo}</button>
      {r && <span className={`text-[12px] ${r.ok ? "text-emerald-700" : "text-red-700"}`}>{r.mensagem}</span>}
    </form>
  );
}
