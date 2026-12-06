import Link from "@/components/Link";
import type { LinhaConciliada } from "@/lib/financeiro/conciliados";
import Desfazer from "./Desfazer";

/** Cabeçalho e linha da aba Conciliados: os mesmos na lista que o servidor desenha e na que chega em partes. */
export function CabecalhoConciliados() {
  return <thead><tr><th>Data</th><th>Extrato</th><th className="text-right">Valor</th><th>Baixou</th><th>Categoria</th><th>Centro de custo</th><th className="w-20"></th></tr></thead>;
}

export function LinhaConciliadaTr({ t, aoDesfazer }: { t: LinhaConciliada; aoDesfazer?: () => void }) {
  return (
    <tr>
      <td className="whitespace-nowrap">{t.data}{t.hora && <span className="ml-1 text-[12px] text-slate-500">{t.hora}</span>}</td>
      <td>{t.descricao}<div className="text-xs text-slate-500">{t.conta}</div></td>
      <td className={`whitespace-nowrap text-right ${t.saida ? "text-red-600" : "text-emerald-700"}`}>{t.valor}</td>
      <td className="text-slate-600">
        {t.situacao === "BOLETO" ? <span className="pilula border-sky-300 bg-sky-50 text-sky-700" title="Boleto recebido: a cobrança do Inter já baixou, não precisa conciliar">Boleto (cobrança Inter)</span>
          : t.situacao === "IGNORADA" ? <span className="pilula border-slate-300 bg-slate-50 text-slate-600">Ignorada</span>
            : t.contas.map((l) => (
              <div key={l.id}>
                {l.avulso ? <span className="etiqueta mr-1 border-sky-300 bg-sky-50 text-sky-700">avulso</span> : null}
                <Link href={`/financeiro/lancamentos/${l.id}`} className="hover:underline">{l.descricao}</Link>{l.pessoa ? ` (${l.pessoa})` : ""}
              </div>
            ))}
      </td>
      <td className="text-slate-600">{t.categorias || "—"}</td>
      <td className="text-slate-600">{t.centros || "—"}</td>
      <td>
        <Desfazer transacaoId={t.id} aoDesfazer={aoDesfazer} />
      </td>
    </tr>
  );
}
