import Link from "@/components/Link";
import type { Licenca } from "@/lib/licenca/licenca";

/** Faixa no topo quando a mensalidade da revenda está para vencer (em dia, com mensagem), atrasada ou só leitura. */
export default function FaixaLicenca({ l }: { l: Licenca }) {
  if (!l.mensagem) return null;
  const cor = l.situacao === "EM_DIA" ? "border-sky-300 bg-sky-50 text-sky-900" : l.situacao === "AVISO" ? "border-amber-300 bg-amber-50 text-amber-900" : "border-red-300 bg-red-50 text-red-900";
  return (
    <div className={`no-print mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded border px-3 py-2 text-[14px] ${cor}`}>
      <span className="font-semibold">{l.mensagem}</span>
      {l.fatura?.link && <a className="underline" href={l.fatura.link} target="_blank" rel="noreferrer">Abrir boleto</a>}
      <Link className="underline" href="/licenca">Pagar com Pix ou linha digitável</Link>
    </div>
  );
}
