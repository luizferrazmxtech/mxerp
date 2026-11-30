"use client";

import { useFormAcao } from "@/components/ui/useFormAcao";
import { completarOrcamentosAcao, type EstadoCompletarOrc } from "./actions";

/** Busca pela API do Gestão Click os produtos dos orçamentos que vieram sem produtos no backup. */
export default function CompletarOrcamentos({ empresas }: { empresas: { id: string; nome: string; cnpj: string }[] }) {
  const [estado, , pendente, form] = useFormAcao<EstadoCompletarOrc>(completarOrcamentosAcao, null);
  const r = estado?.resultado;
  return (
    <div className="space-y-3">
      <form {...form} className="cartao grid gap-3 text-sm sm:grid-cols-2">
        <label className="space-y-1">
          <span>Empresa dos orçamentos</span>
          <select name="empresa" className="campo w-full" defaultValue={empresas[0]?.id}>
            {empresas.map((e) => <option key={e.id} value={e.id}>{e.nome} ({e.cnpj})</option>)}
          </select>
        </label>
        <span className="text-xs text-slate-500 sm:self-end">Use os tokens do Gestão Click dessa empresa. Eles não ficam gravados.</span>
        <label className="space-y-1">
          <span>Token de acesso (access-token)</span>
          <input name="acesso" className="campo w-full" autoComplete="off" required />
        </label>
        <label className="space-y-1">
          <span>Token secreto (secret-access-token)</span>
          <input name="secreto" type="password" className="campo w-full" autoComplete="off" required />
        </label>
        <div className="flex gap-2 sm:col-span-2">
          <button name="modo" value="simular" className="btn-sec" disabled={pendente}>{pendente ? "Consultando o Gestão Click…" : "Simular"}</button>
          <button name="modo" value="gravar" className="btn" disabled={pendente}>Completar produtos</button>
        </div>
      </form>
      {estado && (
        <div className="cartao space-y-2 text-sm">
          <p className={estado.ok ? "font-medium text-emerald-700" : "font-medium text-red-700"}>{estado.mensagem}</p>
          {r && r.naoAchados.length > 0 && <p className="text-amber-700">Não achados na API ({r.naoAchados.length}): {r.naoAchados.slice(0, 60).join(", ")}{r.naoAchados.length > 60 ? "…" : ""}</p>}
          {r && r.semItensNaApi.length > 0 && <p className="text-amber-700">A API também não tem produtos ({r.semItensNaApi.length}): {r.semItensNaApi.slice(0, 60).join(", ")}</p>}
          {r && r.diferentes.length > 0 && (
            <details>
              <summary className="cursor-pointer text-amber-700">{r.diferentes.length} com soma dos produtos diferente do valor de produtos do Gestão Click (o total do orçamento não muda)</summary>
              <ul className="mt-1 list-disc pl-5">{r.diferentes.slice(0, 100).map((d) => <li key={d.numero}>Nº {d.numero}: esperado R$ {d.esperado.toFixed(2)}, itens R$ {d.itens.toFixed(2)}</li>)}</ul>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
