"use client";

import Link from "@/components/Link";

/**
 * Filtro por mês da conciliação, para validar o extrato mês a mês (pedido do Luiz, 30/11).
 * É um formulário GET: a troca do mês passa pelo "Navegando" (mostra "Abrindo…" enquanto o servidor analisa).
 */
export default function FiltroMes({ mes, meses, ocultos, anterior, proximo, temAnterior, temProximo, resumo }: {
  mes: string;
  meses: { valor: string; rotulo: string }[];
  ocultos: Record<string, string | undefined>;
  anterior: string | null;
  proximo: string | null;
  temAnterior: boolean;
  temProximo: boolean;
  resumo: string | null;
}) {
  return (
    <form action="/financeiro/conciliacao" className="flex flex-wrap items-center gap-2">
      {Object.entries(ocultos).filter(([, v]) => v).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <span className="text-[13px] text-slate-600">Mês:</span>
      {temAnterior && anterior
        ? <Link href={anterior} data-rotulo="o mês anterior" className="btn-sec !px-2" title="Mês anterior">‹</Link>
        : <span className="btn-sec !px-2 opacity-40" aria-hidden>‹</span>}
      <select name="mes" className="campo !w-auto !py-1.5" value={mes} onChange={(e) => e.currentTarget.form?.requestSubmit()} aria-label="Mês do extrato">
        <option value="">Todos os meses</option>
        {meses.map((m) => <option key={m.valor} value={m.valor}>{m.rotulo}</option>)}
      </select>
      {temProximo && proximo
        ? <Link href={proximo} data-rotulo="o próximo mês" className="btn-sec !px-2" title="Próximo mês">›</Link>
        : <span className="btn-sec !px-2 opacity-40" aria-hidden>›</span>}
      {resumo && <span className="text-[13px] text-slate-600">{resumo}</span>}
    </form>
  );
}
