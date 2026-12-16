"use client";

import Icone from "@/components/Icone";
import { useFormAcao } from "@/components/ui/useFormAcao";
import { analisarNegociacaoAcao, type Resultado } from "@/lib/veiculos/acoes";

/** Decisão do gerente sobre a proposta: aprovar, devolver com contraproposta ou recusar. */
export default function AnaliseNegociacao({ id, valorProposta, parecer, valorContraproposta }: { id: string; valorProposta: string; parecer: string; valorContraproposta: string }) {
  const [r, , pendente, formAcao] = useFormAcao<Resultado>(analisarNegociacaoAcao, null);
  return (
    <form {...formAcao} className="space-y-3">
      <input type="hidden" name="id" value={id} />
      <label className="block"><span className="rotulo">Parecer para o vendedor</span>
        <textarea name="parecer" defaultValue={parecer} className="campo min-h-20" placeholder="Ex.: aprovo se o usado entrar por R$ 42.000; financiamento só a partir do R2" /></label>
      <label className="block max-w-xs"><span className="rotulo">Valor da contraproposta pelo veículo (R$)</span>
        <input name="valorContraproposta" defaultValue={valorContraproposta} className="campo text-right" placeholder={valorProposta} /></label>
      {r && <p className={`rounded px-3 py-2 text-[13px] ${r.ok ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"}`}>{r.mensagem}</p>}
      <div className="flex flex-wrap gap-2">
        <button name="decisao" value="APROVAR" disabled={pendente} className="btn-verde"><Icone nome="confirmado" size={14} /> Aprovar proposta</button>
        <button name="decisao" value="CONTRAPROPOSTA" disabled={pendente} className="btn-sec"><Icone nome="atualizar" size={14} /> Devolver com contraproposta</button>
        <button name="decisao" value="RECUSAR" disabled={pendente} className="btn-sec text-red-600"><Icone nome="fechar" size={14} /> Recusar</button>
      </div>
    </form>
  );
}
