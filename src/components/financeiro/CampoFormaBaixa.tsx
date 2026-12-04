"use client";

import { useState } from "react";
import { BANDEIRAS, MAX_VEZES } from "@/lib/financeiro/taxasCartao";

export type FormaOpcao = { id: string; nome: string; cartao: "CREDITO" | "DEBITO" | null };

/**
 * Forma de pagamento da baixa, já com a forma da conta. Trocando para cartão com tabela de taxas, pede a bandeira
 * (e as vezes no crédito) para lançar a taxa certa; mantendo a forma, a taxa já lançada fica como está.
 */
export default function CampoFormaBaixa({ formas, inicial, lote }: { formas: FormaOpcao[]; inicial?: string | null; lote?: boolean }) {
  const [id, setId] = useState(inicial ?? "");
  const f = formas.find((x) => x.id === id);
  const rot = (t: string, obrig?: boolean) => (lote ? t : <span className={`rotulo ${obrig ? "obrig" : ""}`}>{t}</span>);
  const cls = lote ? "text-[12px]" : "block";
  return (
    <>
      <label className={cls}>
        {rot("Forma de pagamento", true)}
        <select name="formaPagamentoId" required={!lote} value={id} onChange={(e) => setId(e.target.value)} className="campo">
          <option value="">{lote ? "A de cada conta" : "Escolha"}</option>
          {formas.map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}
        </select>
      </label>
      {f?.cartao && id !== (inicial ?? "") && (
        <div className="grid grid-cols-2 gap-2">
          <label className={cls}>
            {rot("Bandeira")}
            <select name="bandeira" defaultValue="" className="campo"><option value="">—</option>{BANDEIRAS.map((b) => <option key={b}>{b}</option>)}</select>
          </label>
          {f.cartao === "CREDITO" && (
            <label className={cls}>
              {rot("Vezes")}
              <select name="vezes" defaultValue="1" className="campo">{Array.from({ length: MAX_VEZES }, (_, k) => <option key={k} value={k + 1}>{k + 1}x</option>)}</select>
            </label>
          )}
        </div>
      )}
    </>
  );
}
