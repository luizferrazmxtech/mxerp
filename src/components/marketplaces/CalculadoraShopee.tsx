"use client";

import { useMemo, useState } from "react";
import { corMargem } from "@/lib/marketplaces/custosCalc";
import { custosShopee, precoParaMargemShopee, type FaixaTarifa } from "@/lib/marketplaces/tiposShopee";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const num = (s: string) => Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s) || 0;

type Inicial = { preco: string; custo: string; titulo: string; margem: string };
type Fixos = { impostoPct: number; impostoOrigem: string; embalagem: number; outrosPct: number; faixas: FaixaTarifa[]; extra: number };

/**
 * Calculadora de preço da Shopee: a conta é toda local (tabela de comissão da configuração), então refaz enquanto a
 * pessoa digita, sem esperar a API. Mostra o quadro de custos e o preço que dá a margem pedida.
 */
export default function CalculadoraShopee({ inicial, fixos, margemMinima }: { inicial: Inicial; fixos: Fixos; margemMinima: number }) {
  const [f, setF] = useState(inicial);
  const campo = (k: keyof Inicial) => ({ value: f[k], onChange: (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value }) });
  const p = { custo: num(f.custo), impostoPct: fixos.impostoPct, embalagem: fixos.embalagem, outrosPct: fixos.outrosPct, faixas: fixos.faixas, extra: fixos.extra };
  const preco = num(f.preco);
  const c = useMemo(() => (preco > 0 ? custosShopee(preco, p) : null), [preco, f.custo]); // eslint-disable-line react-hooks/exhaustive-deps
  const alvoPct = f.margem ? num(f.margem) : margemMinima;
  const alvo = useMemo(() => (num(f.custo) > 0 ? precoParaMargemShopee(alvoPct, p) : null), [alvoPct, f.custo]); // eslint-disable-line react-hooks/exhaustive-deps
  const linha = (rot: string, v: number, dica?: string) => (
    <tr><td className="text-slate-600" title={dica}>{rot}</td><td className={`text-right ${v ? "text-red-700" : ""}`}>{v ? "− " : ""}{brl(v)}</td></tr>
  );
  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="cartao grid content-start gap-3 p-4 md:grid-cols-3">
        {f.titulo && <div className="text-[13px] md:col-span-3"><b>{f.titulo}</b></div>}
        <label><span className="rotulo">Preço de venda (R$)</span><input {...campo("preco")} inputMode="decimal" className="campo" /></label>
        <label><span className="rotulo">Custo do produto (R$)</span><input {...campo("custo")} inputMode="decimal" className="campo" /></label>
        <label><span className="rotulo">Margem desejada (%)</span><input {...campo("margem")} inputMode="decimal" placeholder={String(margemMinima)} className="campo" /></label>
        <p className="text-[11px] text-slate-500 md:col-span-3">
          Para peça impressa em 3D, some no custo o filamento (gramas × preço do kg), a energia, o desgaste da impressora e o acabamento. A embalagem por pedido já entra pela configuração.
        </p>
        {alvo && (
          <p className="rounded border border-sky-200 bg-sky-50 px-3 py-2 text-[13px] text-sky-900 md:col-span-3">
            Para {alvoPct}% de margem: <b>{brl(alvo.preco)}</b> (fica {alvo.custos.margemPct.toFixed(1)}%, lucro de {brl(alvo.custos.lucro)} por unidade).
            <button type="button" className="ml-2 text-marca underline" onClick={() => setF({ ...f, preco: alvo.preco.toFixed(2) })}>usar este preço</button>
          </p>
        )}
        {num(f.custo) > 0 && !alvo && <p className="text-[13px] text-red-700 md:col-span-3">Com esses custos não há preço que chegue em {alvoPct}% de margem.</p>}
      </div>
      <div className="cartao p-4">
        {!c ? <p className="text-[13px] text-slate-500">Informe o preço para ver o quadro de custos.</p> : (
          <table className="w-full text-[13px]">
            <tbody>
              <tr><td className="font-semibold">Preço</td><td className="text-right font-semibold">{brl(c.preco)}</td></tr>
              {linha(`Comissão da Shopee (${c.tarifaPct}% + ${brl(c.tarifaFixa)} por item)`, c.tarifa, "Já inclui o programa de frete grátis")}
              {linha(`Imposto (${c.impostoPct.toFixed(2)}% · ${fixos.impostoOrigem})`, c.imposto)}
              {c.outros > 0 && linha(`Outros custos (${c.outrosPct}%)`, c.outros)}
              {c.embalagem > 0 && linha("Embalagem", c.embalagem)}
              {linha("Custo do produto", c.custo)}
              <tr className="border-t"><td className="pt-1 font-semibold">Lucro por unidade</td><td className={`pt-1 text-right text-[15px] font-semibold ${corMargem(c.margemPct, margemMinima)}`}>{brl(c.lucro)}</td></tr>
              <tr><td className="text-slate-600">Margem sobre o preço</td><td className={`text-right font-semibold ${corMargem(c.margemPct, margemMinima)}`}>{c.margemPct.toFixed(1)}%</td></tr>
              <tr><td className="text-slate-600">Markup sobre o custo</td><td className="text-right">{c.markupPct.toFixed(0)}%</td></tr>
              <tr><td className="text-slate-600">Repasse da Shopee (estimado)</td><td className="text-right">{brl(c.recebe)}</td></tr>
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
