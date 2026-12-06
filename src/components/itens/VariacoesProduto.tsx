"use client";

import { useState } from "react";
import Icone from "@/components/Icone";
import type { VariacaoForm } from "@/lib/itens/tipos";
import { chaveAtributos, combinacoes, nomeVariacao, type GradeSimples } from "@/lib/itens/variacoes";

/**
 * Variações do produto (cor, tamanho…): escolhe as grades, marca os valores que o produto tem e gera as combinações.
 * Cada linha vira um produto filho com código, código de barras, preço e estoque próprios.
 */
export default function VariacoesProduto({ grades, gradeIds, variacoes, precoPai, un, controlaEstoque, onChange }: {
  grades: GradeSimples[]; gradeIds: string[]; variacoes: VariacaoForm[]; precoPai: string; un: string; controlaEstoque: boolean;
  onChange: (gradeIds: string[], variacoes: VariacaoForm[]) => void;
}) {
  const escolhidas = gradeIds.map((id) => grades.find((g) => g.id === id)).filter((g): g is GradeSimples => !!g);
  // valores marcados de cada grade: os que já têm variação; grade nova começa com todos
  const [marcados, setMarcados] = useState<Record<string, string[]>>(() => Object.fromEntries(escolhidas.map((g) => {
    const usados = g.variacoes.filter((v) => variacoes.some((x) => x.atributos?.[g.nome] === v));
    return [g.id, usados.length ? usados : g.variacoes];
  })));
  const ordem = escolhidas.map((g) => g.nome);

  const alternarGrade = (g: GradeSimples) => {
    if (gradeIds.includes(g.id)) onChange(gradeIds.filter((x) => x !== g.id), variacoes);
    else { setMarcados({ ...marcados, [g.id]: marcados[g.id] ?? g.variacoes }); onChange([...gradeIds, g.id], variacoes); }
  };
  const alternarValor = (g: GradeSimples, v: string) => {
    const atual = marcados[g.id] ?? [];
    setMarcados({ ...marcados, [g.id]: atual.includes(v) ? atual.filter((x) => x !== v) : g.variacoes.filter((x) => x === v || atual.includes(x)) });
  };
  const novas = combinacoes(escolhidas.map((g) => ({ ...g, variacoes: marcados[g.id] ?? [] })));
  const existentes = new Set(variacoes.map((v) => chaveAtributos(v.atributos ?? {})));
  const faltam = novas.filter((a) => !existentes.has(chaveAtributos(a)));
  const gerar = () => onChange(gradeIds, [...variacoes, ...faltam.map((a) => ({ atributos: a, nome: nomeVariacao(a, ordem), codigo: "", gtin: "", preco: "", quantidadeInicial: "", ativo: true }))]);
  const setLinha = (i: number, m: Partial<VariacaoForm>) => onChange(gradeIds, variacoes.map((x, j) => (j === i ? { ...x, ...m } : x)));

  return (
    <div className="mt-4 rounded border border-slate-200 p-3 text-[13px]">
      <div className="mb-1 font-semibold">Variações (cor, tamanho…)</div>
      <p className="mb-2 text-[12px] text-slate-500">
        Cada variação tem código, código de barras, preço e estoque próprios e aparece na venda, no PDV, na compra e no inventário com o nome completo
        (ex.: <i>Vestido Floral - Preto / M</i>). O resto do cadastro (grupo, fiscal, lojas…) vem deste produto.
      </p>

      <div className="mb-2"><span className="rotulo">1. Escolha as grades</span>
        <div className="flex flex-wrap gap-2">
          {grades.map((g) => (
            <label key={g.id} className={`flex cursor-pointer items-center gap-1.5 rounded border px-2 py-1 ${gradeIds.includes(g.id) ? "border-marca bg-marca/10" : "border-slate-300"}`}>
              <input type="checkbox" checked={gradeIds.includes(g.id)} onChange={() => alternarGrade(g)} /> {g.nome}
            </label>
          ))}
          <a href="/grades/adicionar" target="_blank" rel="noreferrer" className="btn-sec"><Icone nome="mais" size={13} /> Cadastrar grade</a>
        </div>
        {!grades.length && <p className="mt-1 text-[12px] text-amber-700">Nenhuma grade cadastrada. Cadastre, por exemplo, &quot;Cor&quot; (Preto, Azul…) e &quot;Tamanho&quot; (P, M, G…) e recarregue a página.</p>}
      </div>

      {escolhidas.map((g) => (
        <div key={g.id} className="mb-2"><span className="rotulo">{g.nome}: marque os que este produto tem</span>
          <div className="flex flex-wrap gap-1.5">
            {g.variacoes.map((v) => {
              const on = (marcados[g.id] ?? []).includes(v);
              return <button type="button" key={v} onClick={() => alternarValor(g, v)} className={`rounded border px-2 py-0.5 ${on ? "border-marca bg-marca text-white" : "border-slate-300 text-slate-600"}`}>{v}</button>;
            })}
          </div>
        </div>
      ))}

      {escolhidas.length > 0 && (
        <button type="button" className="btn mb-3" onClick={gerar} disabled={!faltam.length}>
          <Icone nome="atualizar" size={14} /> {faltam.length ? `2. Gerar ${faltam.length} variaç${faltam.length === 1 ? "ão" : "ões"}` : "Todas as combinações já foram geradas"}
        </button>
      )}

      {variacoes.length > 0 && (
        <div className="overflow-x-auto">
          <table className="tabela">
            <thead><tr>
              <th>Variação</th><th className="w-36">Código</th><th className="w-40">Código de barras</th><th className="w-28 text-right">Preço</th>
              <th className="w-28 text-right">{controlaEstoque ? "Estoque" : ""}</th><th className="w-14 text-center">Ativa</th><th className="w-10"></th>
            </tr></thead>
            <tbody>
              {variacoes.map((v, i) => (
                <tr key={v.id ?? `n${i}`} className={v.ativo === false ? "text-slate-400" : ""}>
                  <td>
                    {Object.keys(v.atributos ?? {}).length
                      ? <span className="font-medium">{nomeVariacao(v.atributos, ordem)}</span>
                      : <input className="campo" placeholder="Variação (ex.: Preto / M)" value={v.nome} onChange={(e) => setLinha(i, { nome: e.target.value })} />}
                  </td>
                  <td><input className="campo" placeholder="automático" value={v.codigo} onChange={(e) => setLinha(i, { codigo: e.target.value })} /></td>
                  <td><input className="campo" value={v.gtin} onChange={(e) => setLinha(i, { gtin: e.target.value.replace(/\s/g, "") })} /></td>
                  <td><input className="campo text-right" placeholder={precoPai || "do produto"} title="Vazio: usa os valores de venda do produto" value={v.preco} onChange={(e) => setLinha(i, { preco: e.target.value })} /></td>
                  <td className="text-right">
                    {!controlaEstoque ? null : v.id
                      ? <span title="Estoque atual (entra por compra, ajuste ou inventário)">{(v.estoque ?? 0).toLocaleString("pt-BR")} {un}</span>
                      : <input className="campo text-right" placeholder="inicial" title="Quantidade inicial (entra no local escolhido na aba Estoque)" value={v.quantidadeInicial} onChange={(e) => setLinha(i, { quantidadeInicial: e.target.value })} />}
                  </td>
                  <td className="text-center"><input type="checkbox" checked={v.ativo !== false} onChange={(e) => setLinha(i, { ativo: e.target.checked })} /></td>
                  <td><button type="button" className="btn-icone text-red-600" title={v.id ? "Remover (se já teve movimento, fica inativa)" : "Remover"}
                    onClick={() => onChange(gradeIds, variacoes.filter((_, j) => j !== i))}><Icone nome="excluir" size={13} /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-[12px] text-slate-500">Código vazio: gera o código do produto + número (ex.: 1050-1). Preço vazio: segue os valores de venda deste produto.</p>
        </div>
      )}
      <button type="button" className="btn-sec mt-2" onClick={() => onChange(gradeIds, [...variacoes, { atributos: {}, nome: "", codigo: "", gtin: "", preco: "", quantidadeInicial: "", ativo: true }])}>
        <Icone nome="mais" size={14} /> Adicionar variação sem grade
      </button>
    </div>
  );
}
