import Link from "@/components/Link";
import type { SituacaoFinanceira } from "@/lib/financeiro/situacaoDocumento";

/** Célula "Financeiro" das listas de vendas e OS: pílula com a situação das contas a receber do documento. */
export default function CelulaFinanceiro({ s, href }: { s: SituacaoFinanceira | null | undefined; href?: string }) {
  if (!s) return <span className="text-slate-400" title="Sem conta a receber lançada">—</span>;
  const pilula = <span className={`pilula whitespace-nowrap ${s.pilula}`} title={s.dica}>{s.rotulo}</span>;
  return (
    <>
      {href ? <Link href={href} className="inline-block">{pilula}</Link> : pilula}
      {s.parcial && <span className="block text-[10px] text-slate-500">{s.parcial}</span>}
    </>
  );
}
