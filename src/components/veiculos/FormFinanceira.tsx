"use client";

import { useState } from "react";
import Link from "@/components/Link";
import Icone from "@/components/Icone";
import { Bloco, Campo } from "@/components/ui/Pagina";
import { useFormAcao } from "@/components/ui/useFormAcao";
import { salvarFinanceiraAcao, type Resultado } from "@/lib/veiculos/acoes";
import type { DadosFinanceira } from "@/lib/veiculos/financeiras";
import { calcularFinanciamento, chaveCoef } from "@/lib/veiculos/negocio";
import { lerNumero } from "@/lib/itens/tipos";

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Cadastro da financeira: dados e a tabela de retornos (linhas) por prazos (colunas) com o coeficiente da parcela. */
export default function FormFinanceira({ inicial, id }: { inicial: DadosFinanceira; id?: string }) {
  const [r, , pendente, formAcao] = useFormAcao<Resultado>(salvarFinanceiraAcao, null);
  const [d, setD] = useState(inicial);
  const [simulado, setSimulado] = useState("50.000,00");
  const set = <K extends keyof DadosFinanceira>(k: K, v: DadosFinanceira[K]) => setD((x) => ({ ...x, [k]: v }));
  const valor = lerNumero(simulado) ?? 0;

  // trocar o código do retorno ou o prazo leva junto os coeficientes já digitados
  const renomear = (de: (k: string) => string | null) => Object.fromEntries(Object.entries(d.coeficientes).map(([k, v]) => [de(k) ?? k, v]));
  const setCodigo = (i: number, novo: string) => {
    const antigo = d.retornos[i].codigo;
    setD({ ...d, retornos: d.retornos.map((x, j) => (j === i ? { ...x, codigo: novo } : x)), coeficientes: renomear((k) => (k.startsWith(`${antigo}|`) ? `${novo.trim().toUpperCase()}|${k.split("|")[1]}` : null)) });
  };
  const setPrazo = (i: number, novo: string) => {
    const antigo = d.prazos[i], limpo = novo.replace(/\D/g, "");
    setD({ ...d, prazos: d.prazos.map((x, j) => (j === i ? limpo : x)), coeficientes: renomear((k) => (k.endsWith(`|${antigo}`) ? `${k.split("|")[0]}|${limpo}` : null)) });
  };
  const setCoef = (codigo: string, prazo: string, v: string) => set("coeficientes", { ...d.coeficientes, [chaveCoef(codigo.trim().toUpperCase(), Number(prazo))]: v });
  const coef = (codigo: string, prazo: string) => d.coeficientes[chaveCoef(codigo.trim().toUpperCase(), Number(prazo))] ?? "";
  const proximoRetorno = () => { const n = d.retornos.length; return d.retornos.some((x) => x.codigo.toUpperCase() === `R${n}`) ? "" : `R${n}`; };
  const proximoPrazo = () => { const m = Math.max(0, ...d.prazos.map((p) => Number(p) || 0)); return m ? String(m + 12) : "12"; };

  return (
    <form {...formAcao}>
      <input type="hidden" name="dados" value={JSON.stringify({ ...d, id })} />
      <Bloco icone="financeiro" titulo={<>Informe os <b>dados</b> da financeira</>}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Campo rotulo="Nome" obrigatorio className="lg:col-span-2"><input className="campo" value={d.nome} onChange={(e) => set("nome", e.target.value)} required autoFocus placeholder="Ex.: Banco X Financiamentos" /></Campo>
          <Campo rotulo="CNPJ"><input className="campo" value={d.cnpj} onChange={(e) => set("cnpj", e.target.value)} /></Campo>
          <Campo rotulo="Situação"><select className="campo" value={d.ativo ? "1" : "0"} onChange={(e) => set("ativo", e.target.value === "1")}><option value="1">Ativa</option><option value="0">Inativa</option></select></Campo>
          <Campo rotulo="Contato (operador)"><input className="campo" value={d.contato} onChange={(e) => set("contato", e.target.value)} /></Campo>
          <Campo rotulo="Telefone"><input className="campo" value={d.telefone} onChange={(e) => set("telefone", e.target.value)} /></Campo>
          <Campo rotulo="E-mail" className="lg:col-span-2"><input className="campo" value={d.email} onChange={(e) => set("email", e.target.value)} /></Campo>
        </div>
      </Bloco>

      <Bloco icone="percentual" titulo={<>Tabela de <b>retornos</b>, <b>prazos</b> e <b>coeficientes</b></>} subtitulo="Copie os números da tabela que a financeira envia para a loja" corpo="p-0">
        <p className="mx-4 mt-3 rounded border border-sky-200 bg-sky-50 px-3 py-2 text-[12px] text-slate-600">
          <b>Como funciona:</b> o retorno é a comissão que a financeira paga à loja sobre o valor financiado. Quanto maior o retorno (R0, R1, R2…), maior o
          juro do cliente. Em cada linha informe o percentual que a loja recebe e, em cada prazo, o coeficiente (fator) da parcela.
          A parcela do cliente é o <b>valor financiado × coeficiente</b> e o retorno da loja é o <b>valor financiado × percentual</b>.
          Esses números mudam de banco para banco e costumam ser atualizados todo mês.
        </p>
        <div className="overflow-x-auto p-4">
          <table className="tabela compacta">
            <thead>
              <tr>
                <th className="w-24">Retorno</th>
                <th className="w-32 text-right">Retorno da loja (%)</th>
                {d.prazos.map((p, i) => (
                  <th key={i} className="w-32">
                    <div className="flex items-center gap-1">
                      <input className="campo w-14 px-1.5 text-right" value={p} onChange={(e) => setPrazo(i, e.target.value)} aria-label={`Prazo ${i + 1} em meses`} />
                      <span className="text-[11px] font-normal text-slate-500">meses</span>
                      <button type="button" className="ml-auto text-red-600 disabled:opacity-30" title="Tirar este prazo" disabled={d.prazos.length === 1} onClick={() => set("prazos", d.prazos.filter((_, j) => j !== i))}><Icone nome="fechar" size={12} /></button>
                    </div>
                  </th>
                ))}
                <th className="w-10"></th>
              </tr>
            </thead>
            <tbody>
              {d.retornos.map((x, i) => {
                const c = calcularFinanciamento(valor, null, lerNumero(x.percentual), null);
                return (
                  <tr key={i}>
                    <td><input className="campo w-20 font-semibold uppercase" value={x.codigo} onChange={(e) => setCodigo(i, e.target.value)} aria-label={`Código do retorno ${i + 1}`} /></td>
                    <td>
                      <input className="campo w-24 text-right" value={x.percentual} placeholder="0,00" onChange={(e) => set("retornos", d.retornos.map((y, j) => (j === i ? { ...y, percentual: e.target.value } : y)))} aria-label={`Percentual do ${x.codigo}`} />
                      {valor > 0 && <div className="mt-0.5 text-right text-[11px] text-emerald-700">{brl(c.valorRetorno)}</div>}
                    </td>
                    {d.prazos.map((p, j) => {
                      const k = lerNumero(coef(x.codigo, p));
                      const parcela = k && valor > 0 ? calcularFinanciamento(valor, k, 0, Number(p)).parcela : null;
                      return (
                        <td key={j}>
                          <input className="campo w-28 text-right" value={coef(x.codigo, p)} placeholder="0,00000" onChange={(e) => setCoef(x.codigo, p, e.target.value)} aria-label={`Coeficiente ${x.codigo} em ${p} meses`} />
                          {parcela != null && <div className="mt-0.5 text-right text-[11px] text-slate-500">{p}x {brl(parcela)}</div>}
                        </td>
                      );
                    })}
                    <td><button type="button" className="btn-icone text-red-600" title="Tirar este retorno" disabled={d.retornos.length === 1} onClick={() => set("retornos", d.retornos.filter((_, j) => j !== i))}><Icone nome="excluir" size={13} /></button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" className="btn-sec" onClick={() => set("retornos", [...d.retornos, { codigo: proximoRetorno(), percentual: "" }])}><Icone nome="mais" size={14} /> Retorno</button>
            <button type="button" className="btn-sec" onClick={() => set("prazos", [...d.prazos, proximoPrazo()])}><Icone nome="mais" size={14} /> Prazo</button>
            <label className="ml-auto flex items-center gap-2 text-[12px] text-slate-600">Simular com valor financiado de R$
              <input className="campo w-32 text-right" value={simulado} onChange={(e) => setSimulado(e.target.value)} />
            </label>
          </div>
          <p className="mt-2 text-[11px] text-slate-500">Os valores em verde (retorno da loja) e as parcelas abaixo de cada coeficiente são a simulação com o valor acima. Coeficiente em branco pode ser digitado na hora da proposta.</p>
        </div>
      </Bloco>

      <Bloco icone="anotacoes" titulo={<><b>Observações</b></>}>
        <textarea className="campo min-h-20" value={d.observacoes} onChange={(e) => set("observacoes", e.target.value)} placeholder="Ex.: entrada mínima, ano mínimo do veículo, tarifa de cadastro, validade da tabela" />
      </Bloco>

      <div className="sticky bottom-0 -mx-4 flex flex-wrap gap-2 border-t bg-white px-4 py-3 md:-mx-5 md:px-5">
        {r && !r.ok && <p className="w-full rounded bg-red-50 px-3 py-2 text-[13px] text-red-700">{r.mensagem}</p>}
        <div className="flex w-full gap-2"><Link href="/veiculos/financeiras" className="btn-sec">Cancelar</Link><button className="btn ml-auto px-5" disabled={pendente}>{pendente ? "Salvando..." : id ? "Salvar" : "Cadastrar"}</button></div>
      </div>
    </form>
  );
}
