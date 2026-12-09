"use client";

import { useState } from "react";
import Link from "@/components/Link";
import Icone from "@/components/Icone";
import { useFormAcao } from "@/components/ui/useFormAcao";
import { salvarNbsServicosAcao, type Resultado } from "@/lib/itens/acoes";
import { fmtNbs, sugerirNbs } from "@/lib/fiscal/nbs";

type Linha = { id: string; codigo: string; nome: string; texto: string; cTribNac: string | null };

/** Serviços sem NBS: cada linha já vem com a NBS mais provável escolhida; o usuário confere e grava tudo de uma vez. */
export default function FormNbsServicos({ linhas, usadas }: { linhas: Linha[]; usadas: Record<string, Record<string, number>> }) {
  const [estado, , pendente, formAcao] = useFormAcao<Resultado>(salvarNbsServicosAcao, null);
  const [valores, setValores] = useState<Record<string, string>>(() =>
    Object.fromEntries(linhas.map((l) => [l.id, fmtNbs(sugerirNbs(l.cTribNac, l.texto, usadas[l.cTribNac ?? ""] ?? {})[0]?.nbs ?? "")])));
  return (
    <form {...formAcao}>
      {estado && <div className={`mb-3 rounded px-3 py-2 text-[13px] ${estado.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-700"}`}>{estado.mensagem}</div>}
      <div className="cartao overflow-x-auto">
        <table className="tabela">
          <thead><tr><th className="w-24">Código</th><th>Serviço</th><th className="w-36">Trib. nacional</th><th className="w-[46%]">NBS</th></tr></thead>
          <tbody>
            {linhas.map((l) => {
              const sug = sugerirNbs(l.cTribNac, l.texto, usadas[l.cTribNac ?? ""] ?? {});
              return (
                <tr key={l.id}>
                  <td>{l.codigo}</td>
                  <td><Link href={`/servicos/${l.id}/editar`} className="hover:underline">{l.nome}</Link></td>
                  <td>{l.cTribNac ? l.cTribNac.replace(/^(\d{2})(\d{2})(\d{2})$/, "$1.$2.$3") : <span className="text-red-600">sem código</span>}</td>
                  <td>
                    <div className="flex gap-2">
                      <input name={`nbs_${l.id}`} className="campo w-36 font-mono" placeholder="1.2001.20.00" value={valores[l.id] ?? ""} onChange={(e) => setValores((v) => ({ ...v, [l.id]: e.target.value }))} />
                      {sug.length > 0 && (
                        <select className="campo min-w-0 flex-1" value="" onChange={(e) => e.target.value && setValores((v) => ({ ...v, [l.id]: fmtNbs(e.target.value) }))}>
                          <option value="">Sugestões ({sug.length})</option>
                          {sug.map((s) => <option key={s.nbs} value={s.nbs}>{fmtNbs(s.nbs)} {s.descricao}</option>)}
                        </select>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {!linhas.length && <tr><td colSpan={4} className="py-10 text-center text-slate-500">Todos os serviços ativos já têm NBS.</td></tr>}
          </tbody>
        </table>
      </div>
      {linhas.length > 0 && (
        <div className="mt-3 flex items-center gap-3">
          <button className="btn" disabled={pendente}><Icone nome="ok" size={14} /> {pendente ? "Gravando..." : "Gravar NBS preenchidas"}</button>
          <span className="text-[12px] text-slate-500">Linhas em branco ficam como estão. Confira a sugestão: ela vem do Anexo VIII da NFS-e e do nome do serviço.</span>
        </div>
      )}
    </form>
  );
}
