"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { BarraProgresso } from "@/components/ui/BarraCarregando";
import type { LinhaConciliada } from "@/lib/financeiro/conciliados";
import { CabecalhoConciliados, LinhaConciliadaTr } from "./LinhaConciliada";

/**
 * Tabela da aba Conciliados. As linhas chegam como dados e são desenhadas aqui (a resposta fica bem menor do que
 * com a tabela desenhada no servidor). Com um mês escolhido (`resto`), a tela chega com a primeira parte e esta
 * tabela busca as outras em partes, com a barra mostrando quantas já chegaram: o mês inteiro continua numa lista
 * só (para conferir tudo junto), mas não fica uma tela parada esperando milhares de linhas de uma vez.
 */
export default function TabelaConciliados({ iniciais, total, resto, vazio }: {
  iniciais: LinhaConciliada[];
  /** Linhas do mês inteiro (só usado com `resto`). */
  total: number;
  /** Mês (e conta) de onde buscar o que falta; sem isto a tabela mostra só o que recebeu. */
  resto: { mes: string; conta?: string } | null;
  vazio: string;
}) {
  const [mais, setMais] = useState<LinhaConciliada[]>([]);
  const [acabou, setAcabou] = useState(!resto || iniciais.length >= total);
  const [erro, setErro] = useState("");
  const [tentativa, setTentativa] = useState(0);
  // linhas desfeitas aqui: saem da lista na hora, sem esperar o servidor nem buscar o mês de novo
  const [desfeitas, setDesfeitas] = useState<Set<string>>(new Set());
  // última linha recebida: o servidor continua depois dela (e não de uma posição, que mudaria se algo fosse desfeito no meio)
  const ultima = useRef(iniciais[iniciais.length - 1]?.id ?? "");

  const chave = resto ? `${resto.mes}|${resto.conta ?? ""}` : "";
  useEffect(() => {
    if (!resto || acabou) return;
    const aborta = new AbortController();
    (async () => {
      try {
        while (!aborta.signal.aborted) {
          const q = new URLSearchParams({ mes: resto.mes, depois: ultima.current, ...(resto.conta ? { conta: resto.conta } : {}) });
          const r = await fetch(`/financeiro/conciliacao/conciliados?${q}`, { signal: aborta.signal, cache: "no-store" });
          const j = (await r.json().catch(() => null)) as { linhas?: LinhaConciliada[]; acabou?: boolean; erro?: string } | null;
          if (!r.ok || !j?.linhas) throw new Error(j?.erro || `O servidor respondeu ${r.status}.`);
          const parte = j.linhas;
          if (parte.length) ultima.current = parte[parte.length - 1].id;
          setMais((m) => [...m, ...parte]);
          if (j.acabou || parte.length === 0) { setAcabou(true); return; }
        }
      } catch (e) {
        if (!aborta.signal.aborted) setErro(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => aborta.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave, tentativa]);

  // depois de um "desfazer" o servidor manda a primeira parte de novo, já sem a linha: a seguinte entra nela e sairia repetida
  const linhas = useMemo(() => {
    const vistos = new Set<string>();
    return [...iniciais, ...mais].filter((l) => !desfeitas.has(l.id) && !vistos.has(l.id) && vistos.add(l.id));
  }, [iniciais, mais, desfeitas]);
  const carregando = !!resto && !acabou;
  const chegaram = Math.min(total, iniciais.length + mais.length);

  return (
    <>
      {carregando && (
        <div className="sticky top-2 z-30" aria-live="polite">
          <BarraProgresso titulo={erro ? "Parou no meio" : "Carregando o mês inteiro…"} feito={chegaram} total={total} unidade="linhas">
            {erro ? (
              <p className="text-[13px] text-red-700">
                Não deu para trazer o resto do mês ({erro}){" "}
                <button type="button" className="font-semibold underline" onClick={() => { setErro(""); setTentativa((t) => t + 1); }}>Tentar de novo</button>
              </p>
            ) : (
              <p className="text-[12px] text-slate-600">As linhas vão aparecendo abaixo. Pode ir conferindo enquanto o resto chega.</p>
            )}
          </BarraProgresso>
        </div>
      )}
      <div className="cartao overflow-x-auto">
        <table className="tabela">
          <CabecalhoConciliados />
          <tbody>
            {linhas.length === 0 && !carregando && <tr><td colSpan={7} className="text-slate-500">{vazio}</td></tr>}
            {linhas.map((t) => <LinhaConciliadaTr key={t.id} t={t} aoDesfazer={() => setDesfeitas((d) => new Set(d).add(t.id))} />)}
          </tbody>
        </table>
      </div>
      {resto && acabou && <p className="text-[12px] text-slate-500">Mês inteiro carregado: {linhas.length.toLocaleString("pt-BR")} linhas.</p>}
    </>
  );
}
