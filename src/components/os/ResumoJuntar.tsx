"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Resumo from "@/components/ui/Resumo";
import { brl } from "@/lib/ui/format";

type Soma = { n: number; total: number; produtos: number; servicos: number; clientes: number; situacoes: number; obras: string[] };
const VAZIO: Soma = { n: 0, total: 0, produtos: 0, servicos: 0, clientes: 0, situacoes: 0, obras: [] };

const caixas = () => Array.from(document.querySelectorAll<HTMLInputElement>("input[name=ids]"));

/** Soma as OS marcadas pelos data-* das caixas da tabela (valor, produtos, serviços, cliente, situação, obra). */
function somar(): Soma {
  const m = caixas().filter((c) => c.checked);
  const n = (c: HTMLInputElement, k: string) => Number(c.dataset[k] ?? 0) || 0;
  return {
    n: m.length,
    total: m.reduce((s, c) => s + n(c, "valor"), 0),
    produtos: m.reduce((s, c) => s + n(c, "produtos"), 0),
    servicos: m.reduce((s, c) => s + n(c, "servicos"), 0),
    clientes: new Set(m.map((c) => c.dataset.cliente)).size,
    situacoes: new Set(m.map((c) => c.dataset.situacao)).size,
    obras: [...new Set(m.map((c) => c.dataset.obra).filter((x): x is string => !!x))],
  };
}

/**
 * Juntar OS: cartões com a quantidade e o valor a faturar das OS marcadas (atualiza a cada caixa marcada) e
 * "Marcar OS da obra": as obras desta página marcam na hora; outra obra abre a lista dela (todas as datas, 100 por
 * página) já marcada. As obras vêm só da empresa atual (a lista do servidor já filtra).
 */
/** `urlObra`: endereço da lista no modo juntar; o nome da obra vai no fim (…&obra=). */
export default function ResumoJuntar({ obras, obraFiltro, marcar, urlObra, totalObra }: {
  obras: string[]; obraFiltro?: string; marcar?: boolean; urlObra: string; totalObra?: number;
}) {
  const router = useRouter();
  const [soma, setSoma] = useState<Soma>(VAZIO);
  const [naPagina, setNaPagina] = useState<{ obra: string; qtd: number }[]>([]);
  const atualizar = useCallback(() => setSoma(somar()), []);

  const marcarObra = useCallback((obra: string) => {
    caixas().forEach((c) => { c.checked = c.dataset.obra === obra; });
    atualizar();
  }, [atualizar]);

  useEffect(() => {
    const qtd = new Map<string, number>();
    caixas().forEach((c) => { const o = c.dataset.obra; if (o) qtd.set(o, (qtd.get(o) ?? 0) + 1); });
    setNaPagina([...qtd].map(([obra, n]) => ({ obra, qtd: n })).sort((a, b) => a.obra.localeCompare(b.obra)));
    if (marcar && obraFiltro) marcarObra(obraFiltro); else atualizar();
    // qualquer caixa (inclusive "marcar todos da página") recalcula
    const ouvir = (e: Event) => { if ((e.target as HTMLElement)?.tagName === "INPUT") atualizar(); };
    document.addEventListener("change", ouvir);
    return () => document.removeEventListener("change", ouvir);
  }, [marcar, obraFiltro, marcarObra, atualizar]);

  const outras = obras.filter((o) => !naPagina.some((p) => p.obra === o));
  const avisos: string[] = [];
  if (soma.clientes > 1) avisos.push(`${soma.clientes} clientes diferentes: só dá para juntar OS do mesmo cliente.`);
  if (soma.situacoes > 1) avisos.push(`${soma.situacoes} situações diferentes: só dá para juntar OS na mesma situação.`);
  const daObraNaPagina = naPagina.find((p) => p.obra === obraFiltro)?.qtd ?? 0;
  if (obraFiltro && totalObra && totalObra > daObraNaPagina) avisos.push(`A obra ${obraFiltro} tem ${totalObra} OS e só ${daObraNaPagina} estão nesta página: troque a página ou aumente as OS por página.`);

  return (
    <div className="col-span-full">
      {(naPagina.length > 0 || obras.length > 0) && (
        <div className="mb-2 flex flex-wrap items-center gap-2 text-[12px]">
          <span className="font-semibold text-slate-700">Marcar OS da obra:</span>
          {naPagina.map((p) => (
            <button key={p.obra} type="button" onClick={() => marcarObra(p.obra)}
              className="whitespace-nowrap rounded border border-amber-300 bg-amber-50 px-2 py-0.5 font-semibold text-amber-800 hover:bg-amber-100"
              title="Marca só as OS desta obra que estão na página">{p.obra} ({p.qtd})</button>
          ))}
          {outras.length > 0 && (
            <select className="campo w-auto py-0.5 text-[12px]" value="" onChange={(e) => { if (e.target.value) router.push(`${urlObra}${encodeURIComponent(e.target.value)}`); }}
              title="Abre todas as OS da obra (todas as datas) já marcadas">
              <option value="">{naPagina.length ? "Outra obra…" : "Escolha a obra…"}</option>
              {outras.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          )}
        </div>
      )}
      {soma.n > 0 && (
        <>
          <Resumo cartoes={[
            { rotulo: "OS marcadas", valor: String(soma.n), legenda: soma.obras.length ? `Obra ${soma.obras.join(", ")}` : `${soma.clientes} cliente(s)`, icone: "os", cor: "tinta" },
            { rotulo: "Total a faturar", valor: brl(soma.total), legenda: "soma das OS marcadas", icone: "dinheiro", cor: "verde" },
            { rotulo: "Produtos", valor: brl(soma.produtos), legenda: "peças das OS marcadas", icone: "produtos", cor: "azul", pct: soma.total > 0 ? (soma.produtos / soma.total) * 100 : 0 },
            { rotulo: "Serviços", valor: brl(soma.servicos), legenda: "mão de obra das OS marcadas", icone: "servicos", cor: "amarelo", pct: soma.total > 0 ? (soma.servicos / soma.total) * 100 : 0 },
          ]} />
          {avisos.map((a) => <p key={a} className="-mt-2 mb-2 rounded bg-amber-50 px-3 py-1.5 text-[12px] text-amber-800">{a}</p>)}
        </>
      )}
    </div>
  );
}
