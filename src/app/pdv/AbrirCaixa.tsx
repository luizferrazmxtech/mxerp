"use client";

import { useFormAcao } from "@/components/ui/useFormAcao";
import Link from "@/components/Link";
import { useEffect, useRef, useState } from "react";
import Icone from "@/components/Icone";
import { abrirCaixaAcao, type ResultadoSimples } from "./actions";

/** Tela de abertura do caixa, como no Gestão Click: valor inicial e opção de lançar no financeiro. */
export default function AbrirCaixa({ empresa }: { empresa: { id: string; nome: string; cnpj: string } | null }) {
  const [r, , pendente, formAcao] = useFormAcao<ResultadoSimples>(abrirCaixaAcao, null);
  const [valor, setValor] = useState("0,00");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      if (e.key === "F2") { e.preventDefault(); ref.current?.focus(); ref.current?.select(); }
    };
    window.addEventListener("keydown", tecla);
    return () => window.removeEventListener("keydown", tecla);
  }, []);
  return (
    <div className="flex min-h-[calc(100vh-50px)] flex-col items-center px-4 pt-6">
      <form {...formAcao} className="w-full max-w-[475px]">
        <section className="cartao">
          <div className="rounded-t-md border-b bg-[#f7f7f7] px-4 py-3">
            <h1 className="flex items-center gap-1.5 text-[17px] font-light"><Icone nome="pdv" size={15} /> Abra o <b className="font-semibold">caixa</b> para começar a vender</h1>
            <p className="text-[11px] text-slate-500">Informe o dinheiro disponível no caixa antes da primeira venda.</p>
          </div>
          {empresa && (
            <div className="border-b border-amber-300 bg-amber-50 px-4 py-3">
              <input type="hidden" name="empresaId" value={empresa.id} />
              <span className="text-[11px] uppercase tracking-wide text-amber-800">Empresa do caixa</span>
              <div className="text-[20px] font-bold leading-tight text-slate-900">{empresa.nome}</div>
              <div className="text-[12px] text-slate-600">CNPJ {empresa.cnpj}</div>
              <label className="mt-2 flex items-start gap-2 text-[13px] font-semibold text-amber-900">
                <input type="checkbox" name="confirmaEmpresa" required className="mt-0.5 h-4 w-4 accent-marca" />
                Confirmo que as vendas deste caixa são da {empresa.nome}
              </label>
              <span className="mt-1 block text-[11px] text-slate-600">Empresa errada? <Link href="/vendas" className="underline">Saia do PDV</Link> e troque no cartão da empresa, no topo do menu, antes de abrir.</span>
            </div>
          )}
          <div className="p-4">
            <span className="rotulo">Valor da abertura</span>
            <div className="flex">
              <span className="flex items-center rounded-l border border-r-0 border-slate-300 bg-slate-50 px-3 text-slate-500">R$</span>
              <input ref={ref} name="valor" autoFocus className="campo rounded-l-none py-2.5 text-right text-[16px]" inputMode="decimal"
                value={valor} onChange={(e) => setValor(e.target.value)} onFocus={(e) => e.target.select()} />
            </div>
            <label className="mt-4 flex items-center gap-3 border-t pt-4">
              <Icone nome="dinheiro" size={18} className="text-slate-600" />
              <span className="flex-1"><span className="block text-[13px] font-semibold">Gerar um recebimento no financeiro</span>
                <span className="text-[11px] text-slate-500">O valor da abertura entra como recebimento na conta Caixa.</span></span>
              <input type="checkbox" name="recebimento" className="h-4 w-8 accent-marca" />
            </label>
          </div>
        </section>
        {r && !r.ok && <p className="mt-2 text-[13px] text-red-700">{r.mensagem}</p>}
        <div className="mt-3 flex justify-between">
          <Link href="/vendas/balcao" className="btn-sec">Cancelar</Link>
          <button className="btn px-4" disabled={pendente}>Abrir caixa</button>
        </div>
      </form>
      <div className="mt-auto mb-6 w-full max-w-5xl rounded-md border bg-white py-2 text-center text-[12px] text-slate-600">
        <kbd className="rounded border bg-slate-50 px-1.5">F2</kbd> Mudar o valor <span className="mx-3" />
        <kbd className="rounded border bg-slate-50 px-1.5">Enter</kbd> Confirmar abertura
      </div>
    </div>
  );
}
