"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { criarPromocaoCanalAcao, simularPromocaoCanalAcao } from "@/lib/marketplaces/motor/acoes";
import { BarraCarregando } from "@/components/ui/BarraCarregando";

const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const hoje = (dias = 0) => new Date(Date.now() + dias * 86400000).toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });

import type { AnuncioPromo } from "./CriarPromocaoShopee";

/**
 * Cria uma promoção de preço fixo no marketplace para um anúncio. Primeiro simula a margem no preço digitado,
 * depois pede a confirmação; só então a promoção é criada no marketplace.
 */
export default function CriarPromocaoCanal({ anuncios, inicial, nome }: { anuncios: AnuncioPromo[]; inicial?: string; nome: string }) {
  const router = useRouter();
  const [id, setId] = useState(inicial && anuncios.some((a) => a.id === inicial) ? inicial : "");
  const [estado, setEstado] = useState<{ ok: boolean; mensagem: string } | null>(null);
  const [fase, setFase] = useState<"" | "simulando" | "criando">("");
  const escolhido = anuncios.find((a) => a.id === id);

  async function enviar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const t = String(f.get("preco") ?? "").trim();
    const preco = Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t);
    if (!escolhido) { setEstado({ ok: false, mensagem: "Escolha o anúncio" }); return; }
    if (!(preco > 0)) { setEstado({ ok: false, mensagem: "Informe o preço na promoção" }); return; }
    if (preco >= escolhido.preco) { setEstado({ ok: false, mensagem: `O preço da promoção tem que ser menor que o preço de hoje (${reais(escolhido.preco)})` }); return; }
    setEstado(null);
    try {
      setFase("simulando");
      const s = await simularPromocaoCanalAcao(escolhido.id, preco);
      if (!s.ok) { setEstado(s); return; }
      const m = s.margemPct ?? 0, min = s.margemMinima ?? 10;
      const conta = `Margem neste preço: ${m.toFixed(1).replace(".", ",")}%${s.lucro != null ? ` (${reais(s.lucro)} por unidade)` : ""}.`
        + (m < 0 ? " ATENÇÃO: o anúncio dá PREJUÍZO." : m < min ? ` ATENÇÃO: abaixo da margem mínima de ${min}%.` : "");
      const desc = (((escolhido.preco - preco) / escolhido.preco) * 100).toFixed(0);
      if (!window.confirm(`Criar promoção para "${escolhido.titulo}" por ${reais(preco)} (-${desc}%), de ${f.get("inicio")} a ${f.get("fim")}?\n\n${conta}\n\nO preço muda no marketplace quando a promoção começar.`)) return;
      setFase("criando");
      f.set("id", escolhido.id); f.set("preco", preco.toFixed(2));
      const r = await criarPromocaoCanalAcao(null, f);
      setEstado(r);
      if (r?.ok) router.refresh();
    } finally { setFase(""); }
  }

  return (
    <form onSubmit={(e) => void enviar(e)} className="cartao mb-4 grid gap-3 p-4 md:grid-cols-[minmax(0,2fr)_repeat(4,minmax(0,1fr))_auto] md:items-end">
      <label className="text-[12px] text-slate-600">Anúncio
        <select value={id} onChange={(e) => setId(e.target.value)} className="campo mt-1 h-9 w-full text-[13px]">
          <option value="">Escolha…</option>
          {anuncios.map((a) => <option key={a.id} value={a.id}>{a.titulo} · {reais(a.preco)}{a.sku ? ` · ${a.sku}` : ""}</option>)}
        </select>
      </label>
      <label className="text-[12px] text-slate-600">Preço na promoção
        <input name="preco" key={id} defaultValue={escolhido ? (escolhido.preco * 0.9).toFixed(2).replace(".", ",") : ""} inputMode="decimal" className="campo mt-1 h-9 w-full text-[13px]" />
      </label>
      <label className="text-[12px] text-slate-600">Início
        <input type="date" name="inicio" defaultValue={hoje(1)} min={hoje()} className="campo mt-1 h-9 w-full text-[13px]" title="Começa à meia-noite. Se for hoje, o marketplace pode exigir alguns minutos de antecedência." />
      </label>
      <label className="text-[12px] text-slate-600">Fim
        <input type="date" name="fim" defaultValue={hoje(8)} min={hoje()} className="campo mt-1 h-9 w-full text-[13px]" title="Até 180 dias" />
      </label>
      <label className="text-[12px] text-slate-600">Limite por comprador
        <input name="limite" inputMode="numeric" placeholder="sem limite" className="campo mt-1 h-9 w-full text-[13px]" />
      </label>
      <div className="flex flex-col gap-1">
        <input type="hidden" name="nome" value={escolhido ? `MXERP ${escolhido.titulo}`.slice(0, 60) : ""} />
        <button className="btn h-9 text-[13px]" disabled={!!fase}>{fase === "simulando" ? "Simulando…" : fase === "criando" ? "Criando…" : "Simular e criar"}</button>
      </div>
      {fase && <div className="md:col-span-6"><BarraCarregando titulo={fase === "simulando" ? "Calculando a margem" : `Criando a promoção ${nome}`} segundos={fase === "simulando" ? 3 : 8} etapas={fase === "simulando" ? [{ ate: 100, texto: "Somando tarifa, imposto, embalagem e custo…" }] : [{ ate: 50, texto: "Criando a promoção…" }, { ate: 100, texto: "Colocando o produto na promoção…" }]} /></div>}
      {estado && <p className={`text-[12px] md:col-span-6 ${estado.ok ? "text-emerald-700" : "text-red-700"}`}>{estado.mensagem}</p>}
    </form>
  );
}
