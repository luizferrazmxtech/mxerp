import type { SituacaoFinanceira } from "@/lib/financeiro/situacaoDocumento";

const dataBr = (d: Date) => d.toLocaleDateString("pt-BR", { timeZone: "UTC" });
/** acima disso a célula mostra as primeiras e "+N", com todas no title */
const MAX = 6;

/**
 * Célula "Vencimento" das listas de vendas e OS: o vencimento de cada parcela a receber do documento, em ordem.
 * Paga em verde com ✓, vencida em aberto em vermelho, a vencer em cinza escuro.
 */
export default function CelulaVencimentos({ s }: { s: SituacaoFinanceira | null | undefined }) {
  const ps = s?.parcelas ?? [];
  if (!ps.length) return <span className="text-slate-400" title="Sem conta a receber lançada">—</span>;
  const n = ps.length;
  const rotulo = (p: (typeof ps)[number], i: number) => `${n > 1 ? `${i + 1}/${n} ` : ""}${dataBr(p.vencimento)}${p.pago ? " (paga)" : p.vencida ? " (vencida)" : ""}`;
  const mostrar = n > MAX ? ps.slice(0, MAX - 1) : ps;
  return (
    <div className="whitespace-nowrap leading-tight" title={ps.map(rotulo).join("\n")}>
      {mostrar.map((p, i) => (
        <div key={i} className={p.pago ? "text-emerald-700" : p.vencida ? "font-semibold text-red-600" : "text-slate-800"}>
          {n > 1 && <span className="mr-1 text-[10px] font-normal text-slate-400">{i + 1}/{n}</span>}
          {dataBr(p.vencimento)}
          {p.pago && <span className="ml-1 text-[11px]">✓</span>}
        </div>
      ))}
      {n > MAX && <div className="text-[11px] text-slate-500">+{n - mostrar.length} parcelas</div>}
    </div>
  );
}
