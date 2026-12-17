"use client";

import { useState } from "react";
import Icone from "@/components/Icone";
import { Bloco } from "@/components/ui/Pagina";
import FormAcao from "@/components/financeiro/FormAcao";
import { salvarEmpresasUsuario } from "../../actions";

type Loja = { id: string; nome: string; cnpj: string; ativa: boolean };
type Usuario = { id: string; nome: string; email: string; papel: string; lojas: string[]; papelPorLoja: Record<string, string> };

const curto = (rotulo: string) => rotulo.split(" (")[0];

/** Usuários › Empresas: em quais empresas o usuário entra e o papel dele em cada uma. */
export default function FormEmpresasUsuario({ usuario, lojas, papeis }: { usuario: Usuario; lojas: Loja[]; papeis: [string, string][] }) {
  const [todas, setTodas] = useState(!usuario.lojas.length);
  const [marcadas, setMarcadas] = useState<string[]>(usuario.lojas.length ? usuario.lojas : lojas.filter((l) => l.ativa).map((l) => l.id));
  const [papel, setPapel] = useState<Record<string, string>>(usuario.papelPorLoja);
  const geral = papeis.find(([v]) => v === usuario.papel)?.[1] ?? usuario.papel;
  const comAcesso = (id: string) => todas ? lojas.find((l) => l.id === id)?.ativa : marcadas.includes(id);
  const total = todas ? lojas.filter((l) => l.ativa).length : marcadas.length;

  return (
    <FormAcao acao={salvarEmpresasUsuario} limpar={false} className="space-y-4">
      <input type="hidden" name="id" value={usuario.id} />
      <input type="hidden" name="modo" value={todas ? "todas" : "marcadas"} />

      <Bloco icone="clientes" titulo={<><b>{usuario.nome}</b></>} subtitulo={`${usuario.email || "sem e-mail"} · Papel geral: ${geral}`}>
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            { v: true, t: "Todas as empresas", d: "Entra em todas, inclusive nas que forem cadastradas depois, e pode trocar de empresa no topo do menu." },
            { v: false, t: "Só as empresas marcadas", d: "Não vê, não seleciona e não abre por link nada das outras empresas." },
          ].map((o) => (
            <button type="button" key={String(o.v)} onClick={() => setTodas(o.v)}
              className={`flex items-start gap-3 rounded border p-3 text-left ${todas === o.v ? "border-marca bg-marca/5" : "border-slate-200 hover:bg-slate-50"}`}>
              <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${todas === o.v ? "border-marca" : "border-slate-300"}`}>
                {todas === o.v && <span className="h-2 w-2 rounded-full bg-marca" />}
              </span>
              <span><span className="block text-[13px] font-semibold">{o.t}</span><span className="text-[12px] text-slate-500">{o.d}</span></span>
            </button>
          ))}
        </div>
      </Bloco>

      <Bloco icone="lojas" titulo={<>Acesso e <b>papel por empresa</b></>}
        subtitulo="O papel da empresa vale quando ela está selecionada no topo do menu; o que cada papel pode fazer fica em Permissões por ação."
        acoes={<span className="text-[12px] text-slate-500">{total} de {lojas.filter((l) => l.ativa).length} empresas com acesso</span>} corpo="p-0">
        <div className="overflow-x-auto">
          <table className="tabela">
            <thead><tr><th className="w-20 text-center">Acesso</th><th>Empresa</th><th className="w-48">CNPJ</th><th className="w-72">Papel nesta empresa</th></tr></thead>
            <tbody>
              {lojas.map((l) => {
                const ok = !!comAcesso(l.id);
                const diferente = ok && papel[l.id] && papel[l.id] !== usuario.papel;
                return (
                  <tr key={l.id} className={ok ? "" : "text-slate-400"}>
                    <td className="text-center">
                      {todas ? (
                        <span className={`inline-flex h-5 w-5 items-center justify-center rounded border ${ok ? "border-marca bg-marca text-white" : "border-slate-300"}`}>{ok && <Icone nome="ok" size={13} />}</span>
                      ) : (
                        <input type="checkbox" name="loja" value={l.id} checked={ok} disabled={!l.ativa && !ok} aria-label={`Acesso a ${l.nome}`}
                          onChange={() => setMarcadas((m) => (m.includes(l.id) ? m.filter((x) => x !== l.id) : [...m, l.id]))} />
                      )}
                    </td>
                    <td className="uppercase">{l.nome}{!l.ativa && <span className="ml-2 text-[11px] normal-case text-slate-400">(inativa)</span>}</td>
                    <td>{l.cnpj}</td>
                    <td>
                      <select name={`papel_${l.id}`} className={`campo ${diferente ? "border-amber-300 bg-amber-50" : ""}`} disabled={!ok}
                        value={papel[l.id] ?? ""} onChange={(e) => setPapel((p) => ({ ...p, [l.id]: e.target.value }))}>
                        <option value="">Igual ao geral ({curto(geral)})</option>
                        {papeis.filter(([v]) => v !== usuario.papel).map(([v, r]) => <option key={v} value={v}>{curto(r)}</option>)}
                      </select>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Bloco>

      <div className="flex flex-wrap items-center gap-2">
        <button className="btn"><Icone nome="ok" size={14} /> Salvar</button>
        <span className="text-[12px] text-slate-500">Quem está usando o sistema passa a ver só as empresas liberadas na próxima tela que abrir.</span>
      </div>
    </FormAcao>
  );
}
