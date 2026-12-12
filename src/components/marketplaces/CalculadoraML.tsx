"use client";

import { useState } from "react";
import { simularAcao, type RespostaSimulacao } from "@/lib/marketplaces/acoes";
import { corMargem, TIPOS_ANUNCIO } from "@/lib/marketplaces/custosCalc";
import { BarraCarregando } from "@/components/ui/BarraCarregando";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const num = (s: string) => Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s) || 0;

type Inicial = { preco: string; custo: string; tipo: string; categoriaId: string; anuncioId: string; produtoId: string; titulo: string; margem: string };

/** Calculadora de preço do Mercado Livre: quadro de custos do Clássico e do Premium lado a lado e o preço para a margem pedida. */
export default function CalculadoraML({ inicial, margemMinima }: { inicial: Inicial; margemMinima: number }) {
  const [f, setF] = useState(inicial);
  const [res, setRes] = useState<Record<string, RespostaSimulacao> | null>(null);
  const [rodando, setRodando] = useState(false);
  const campo = (k: keyof Inicial) => ({ value: f[k], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value }) });

  async function calcular(e: React.FormEvent) {
    e.preventDefault();
    setRodando(true);
    try {
      const base = { preco: num(f.preco), custo: num(f.custo), categoriaId: f.categoriaId, anuncioId: f.anuncioId, produtoId: f.produtoId, margemPct: f.margem ? num(f.margem) : undefined };
      const tipos = ["gold_special", "gold_pro"];
      const lista = await Promise.all(tipos.map((tipo) => simularAcao({ ...base, tipo })));
      setRes(Object.fromEntries(tipos.map((t, i) => [t, lista[i]])));
    } finally { setRodando(false); }
  }

  const linha = (rot: string, v: number, neg = true, dica?: string) => (
    <tr><td className="text-slate-600" title={dica}>{rot}</td><td className={`text-right ${neg && v ? "text-red-700" : ""}`}>{neg && v ? "− " : ""}{brl(v)}</td></tr>
  );

  return (
    <div className="space-y-4">
      <form onSubmit={calcular} className="cartao grid gap-3 p-4 md:grid-cols-6">
        {f.titulo && <div className="text-[13px] md:col-span-6"><b>{f.titulo}</b>{f.anuncioId && <span className="ml-2 font-mono text-[11px] text-slate-500">{f.anuncioId}</span>}</div>}
        <label><span className="rotulo">Preço de venda (R$)</span><input {...campo("preco")} inputMode="decimal" required className="campo" /></label>
        <label><span className="rotulo">Custo do produto (R$)</span><input {...campo("custo")} inputMode="decimal" className="campo" /></label>
        <label><span className="rotulo">Margem desejada (%)</span><input {...campo("margem")} inputMode="decimal" placeholder={String(margemMinima)} className="campo" /></label>
        <label className="md:col-span-2"><span className="rotulo">Categoria do ML (opcional, muda a comissão)</span><input {...campo("categoriaId")} placeholder="ex.: MLB1648" className="campo font-mono" /></label>
        <div className="flex items-end"><button className="btn w-full" disabled={rodando}>{rodando ? "Calculando…" : "Calcular"}</button></div>
        {rodando && <div className="md:col-span-6"><BarraCarregando titulo="Consultando o Mercado Livre" segundos={6} etapas={[{ ate: 40, texto: "Tarifa de venda…" }, { ate: 75, texto: "Frete…" }, { ate: 100, texto: "Preço para a margem…" }]} /></div>}
      </form>

      {res && (
        <div className="grid gap-4 md:grid-cols-2">
          {Object.entries(res).map(([tipo, r]) => (
            <div key={tipo} className="cartao p-4">
              <div className="mb-2 flex items-center justify-between"><b>{TIPOS_ANUNCIO[tipo]}</b>{tipo === "gold_pro" && <span className="text-[11px] text-slate-500">parcelado sem juros para o comprador</span>}</div>
              {!r.ok ? <p className="text-[13px] text-red-700">{r.mensagem}</p> : (
                <>
                  <table className="w-full text-[13px]">
                    <tbody>
                      <tr><td className="font-semibold">Preço</td><td className="text-right font-semibold">{brl(r.s.preco)}</td></tr>
                      {linha(`Tarifa do ML (${r.s.tarifaPct.toFixed(1)}%${r.s.tarifaFixa ? ` + ${brl(r.s.tarifaFixa)}` : ""})`, r.s.tarifa)}
                      {linha("Frete pago por você", r.s.frete, true, "A partir de R$ 79 o frete grátis é obrigatório e o vendedor paga parte dele")}
                      {linha(`Imposto (${r.s.impostoPct.toFixed(2)}% · ${r.s.impostoOrigem})`, r.s.imposto)}
                      {r.s.outros > 0 && linha(`Outros custos (${r.s.outrosPct}%)`, r.s.outros)}
                      {r.s.embalagem > 0 && linha("Embalagem", r.s.embalagem)}
                      {linha("Custo do produto", r.s.custo)}
                      <tr className="border-t"><td className="pt-1 font-semibold">Lucro por unidade</td><td className={`pt-1 text-right text-[15px] font-semibold ${corMargem(r.s.margemPct, margemMinima)}`}>{brl(r.s.lucro)}</td></tr>
                      <tr><td className="text-slate-600">Margem sobre o preço</td><td className={`text-right font-semibold ${corMargem(r.s.margemPct, margemMinima)}`}>{r.s.margemPct.toFixed(1)}%</td></tr>
                      <tr><td className="text-slate-600">Cai na conta do Mercado Pago</td><td className="text-right">{brl(r.s.recebe)}</td></tr>
                    </tbody>
                  </table>
                  {r.s.freteDesconhecido && <p className="mt-2 text-[11px] text-amber-700">Frete não calculado: cadastre peso e medidas no produto (ou calcule a partir do anúncio publicado).</p>}
                  {r.sugerido && (
                    <p className="mt-3 rounded border border-sky-200 bg-sky-50 px-3 py-2 text-[13px] text-sky-900">
                      Para {f.margem || margemMinima}% de margem: <b>{brl(r.sugerido.preco)}</b> (fica {r.sugerido.margemPct.toFixed(1)}%).
                      <button type="button" className="ml-2 text-marca underline" onClick={() => setF({ ...f, preco: r.sugerido!.preco.toFixed(2) })}>usar este preço</button>
                    </p>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
