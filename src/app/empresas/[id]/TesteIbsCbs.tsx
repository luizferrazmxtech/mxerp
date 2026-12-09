"use client";

import { useState, useTransition } from "react";
import Icone from "@/components/Icone";
import { testarIbsCbsAcao } from "../actions";

/** Envia uma DPS de teste com IBS/CBS à produção restrita e mostra a resposta da Sefin. */
export default function TesteIbsCbs({ empresaId }: { empresaId: string }) {
  const [pendente, start] = useTransition();
  const [r, setR] = useState<{ ok: boolean; mensagem: string } | null>(null);
  return (
    <div className="rounded-md border border-slate-200 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn-sec" disabled={pendente} onClick={() => start(async () => { setR(null); setR(await testarIbsCbsAcao(empresaId)); })}>
          <Icone nome="envios" size={14} /> {pendente ? "Enviando à produção restrita..." : "Testar IBS/CBS na produção restrita"}
        </button>
        <span className="text-[11px] text-slate-500">Manda uma NFS-e de R$ 1,00 ao ambiente de testes do governo (sem valor fiscal, série 49999). Salve a empresa antes de testar.</span>
      </div>
      {r && <p className={`mt-2 rounded px-3 py-2 text-[13px] ${r.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-700"}`}>{r.mensagem}</p>}
    </div>
  );
}
