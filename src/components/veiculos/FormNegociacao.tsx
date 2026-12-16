"use client";

import { useState } from "react";
import Link from "@/components/Link";
import Icone from "@/components/Icone";
import { Bloco, Campo } from "@/components/ui/Pagina";
import { useFormAcao } from "@/components/ui/useFormAcao";
import BuscaPessoa from "@/components/orcamentos/BuscaPessoa";
import { salvarNegociacaoAcao, type Resultado } from "@/lib/veiculos/acoes";
import {
  PAGAMENTOS_A_VISTA, TIPOS_PAGAMENTO, calcularFinanciamento, chaveCoef,
  type DadosNegociacao, type PagamentoProposta, type TabelaFinanceira,
} from "@/lib/veiculos/negocio";
import { lerNumero } from "@/lib/itens/tipos";

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const n2 = (n: number) => n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export type VeiculoProposta = { id: string; titulo: string; placa: string | null; avista: number; parcelado: number | null; situacao: string };
export type VistoriaProposta = { id: string; numero: number; titulo: string; placa: string | null; dono: string; situacao: string; valorAvaliado: number | null; valorFipe: number | null };

/** Proposta do cliente por um veículo: valor oferecido e como paga (usado na troca, financiamento, dinheiro, Pix…). */
export default function FormNegociacao({ inicial, id, cliente, veiculos, financeiras, vistorias, vendedores, temTabelas }: {
  inicial: DadosNegociacao; id?: string; cliente?: { id: string; nome: string } | null;
  veiculos: VeiculoProposta[]; financeiras: TabelaFinanceira[]; vistorias: VistoriaProposta[]; vendedores: { id: string; nome: string }[];
  /** existe tabela de valor "parcelado" na loja */
  temTabelas: boolean;
}) {
  const [r, , pendente, formAcao] = useFormAcao<Resultado>(salvarNegociacaoAcao, null);
  const [d, setD] = useState(inicial);
  const set = <K extends keyof DadosNegociacao>(k: K, v: DadosNegociacao[K]) => setD((x) => ({ ...x, [k]: v }));
  const setPag = (i: number, p: Partial<PagamentoProposta>) => setD((x) => ({ ...x, pagamentos: x.pagamentos.map((y, j) => (j === i ? { ...y, ...p } : y)) }));

  const veiculo = veiculos.find((v) => v.id === d.produtoId);
  const valorTabela = veiculo ? (d.tabela === "PARCELADO" ? veiculo.parcelado ?? veiculo.avista : veiculo.avista) : 0;
  const proposta = lerNumero(d.valorProposta) ?? 0;
  const soma = d.pagamentos.reduce((s, p) => s + (lerNumero(p.valor) ?? 0), 0);
  const falta = Math.round((proposta - soma) * 100) / 100;
  const temParcelado = d.pagamentos.some((p) => !PAGAMENTOS_A_VISTA.has(p.tipo) && p.tipo !== "TROCA" && !(p.tipo === "CARTAO_CREDITO" && (Number(p.vezes) || 1) <= 1));

  const escolherVeiculo = (pid: string) => {
    const v = veiculos.find((x) => x.id === pid);
    // sem valor digitado, a proposta começa no preço da tabela escolhida
    setD((x) => ({ ...x, produtoId: pid, valorProposta: v && !(lerNumero(x.valorProposta) ?? 0) ? n2(x.tabela === "PARCELADO" ? v.parcelado ?? v.avista : v.avista) : x.valorProposta }));
  };
  const novoPagamento = (tipo: string) => setD((x) => ({ ...x, pagamentos: [...x.pagamentos, { tipo, valor: falta > 0 && tipo !== "TROCA" ? n2(falta) : "", observacao: "", vezes: tipo === "CARTAO_CREDITO" ? "1" : undefined }] }));

  return (
    <form {...formAcao}>
      <input type="hidden" name="dados" value={JSON.stringify({ ...d, id })} />

      <Bloco icone="veiculo" titulo={<><b>Veículo</b> e <b>cliente</b> da proposta</>}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Campo rotulo="Veículo" obrigatorio className="lg:col-span-2">
            <select className="campo" value={d.produtoId} onChange={(e) => escolherVeiculo(e.target.value)} required>
              <option value="">Selecione o veículo</option>
              {veiculos.map((v) => <option key={v.id} value={v.id}>{v.titulo}{v.placa ? ` · ${v.placa}` : ""} · {brl(v.avista)}{v.situacao === "reservado" ? " (reservado)" : ""}</option>)}
            </select>
          </Campo>
          <Campo rotulo="Vendedor"><select className="campo" value={d.vendedorId} onChange={(e) => set("vendedorId", e.target.value)}>{vendedores.map((v) => <option key={v.id} value={v.id}>{v.nome}</option>)}</select></Campo>
          <Campo rotulo="Proposta válida até"><input type="date" className="campo" value={d.validade} onChange={(e) => set("validade", e.target.value)} /></Campo>
          <Campo rotulo="Cliente cadastrado" className="lg:col-span-2"><BuscaPessoa papel="cliente" inicial={cliente ?? null} onEscolher={(p) => set("clienteId", p?.id ?? "")} placeholder="Digite para buscar o cliente" /></Campo>
          <Campo rotulo="Ou nome do interessado"><input className="campo" value={d.interessado} onChange={(e) => set("interessado", e.target.value)} /></Campo>
          <Campo rotulo="Telefone"><input className="campo" value={d.telefone} onChange={(e) => set("telefone", e.target.value)} /></Campo>
        </div>
      </Bloco>

      <Bloco icone="valor" titulo={<><b>Valor</b> da proposta</>} subtitulo="Quanto o cliente oferece pelo veículo, comparado com a tabela">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="lg:col-span-2">
            <span className="rotulo">Tabela de valor</span>
            <div className="flex overflow-hidden rounded border border-slate-300">
              {(["AVISTA", "PARCELADO"] as const).map((t) => {
                const v = veiculo ? (t === "PARCELADO" ? veiculo.parcelado : veiculo.avista) : null;
                return (
                  <button type="button" key={t} aria-pressed={d.tabela === t} disabled={t === "PARCELADO" && !!veiculo && veiculo.parcelado == null}
                    className={`flex-1 border-l border-slate-300 px-3 py-1.5 text-left text-[13px] first:border-l-0 disabled:opacity-50 ${d.tabela === t ? "bg-tinta text-white" : "bg-white hover:bg-slate-50"}`}
                    onClick={() => set("tabela", t)}>
                    <div className="font-semibold">{t === "AVISTA" ? "À vista" : "Parcelado"}</div>
                    <div className={`text-[11px] ${d.tabela === t ? "text-slate-300" : "text-slate-500"}`}>{t === "AVISTA" ? "Pix, débito, dinheiro" : "cartão parcelado, financiamento"}{v != null ? ` · ${brl(v)}` : veiculo && t === "PARCELADO" ? " · sem valor" : ""}</div>
                  </button>
                );
              })}
            </div>
            {!temTabelas && <p className="mt-1 text-[11px] text-slate-500">Para ter preço parcelado diferente, marque uma tabela como “Parcelado” em Itens › Valores de venda.</p>}
            {temParcelado && d.tabela === "AVISTA" && veiculo?.parcelado != null && <p className="mt-1 text-[11px] text-amber-700">Há pagamento parcelado ou financiado: a tabela indicada é a Parcelado.</p>}
          </div>
          <Campo rotulo="Valor de tabela (R$)"><input className="campo text-right" readOnly value={veiculo ? n2(valorTabela) : ""} /></Campo>
          <Campo rotulo="Valor da proposta (R$)" obrigatorio><input className="campo text-right text-[15px] font-semibold" value={d.valorProposta} onChange={(e) => set("valorProposta", e.target.value)} /></Campo>
        </div>
        {veiculo && proposta > 0 && (
          <p className={`mt-2 text-[12px] ${proposta < valorTabela ? "text-red-700" : "text-emerald-700"}`}>
            {proposta === valorTabela ? "Proposta no valor da tabela." : `${brl(Math.abs(proposta - valorTabela))} ${proposta < valorTabela ? "abaixo" : "acima"} da tabela (${((Math.abs(proposta - valorTabela) / valorTabela) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%).`}
          </p>
        )}
      </Bloco>

      <Bloco icone="dinheiro" titulo={<>Como o cliente vai <b>pagar</b></>} subtitulo="Some as formas até fechar o valor da proposta" corpo="p-0">
        <div className="divide-y divide-slate-200">
          {d.pagamentos.map((p, i) => {
            const valor = lerNumero(p.valor) ?? 0;
            const fin = financeiras.find((f) => f.id === p.financeiraId);
            const ret = fin?.retornos.find((x) => x.codigo === p.retorno);
            const coefTabela = fin && p.retorno && p.prazo ? fin.coeficientes[chaveCoef(p.retorno, Number(p.prazo))] : undefined;
            const coef = coefTabela ?? lerNumero(p.coeficiente ?? "") ?? null;
            const calc = p.tipo === "FINANCIAMENTO" ? calcularFinanciamento(valor, coef, ret?.percentual, Number(p.prazo) || null) : null;
            const vis = vistorias.find((v) => v.id === p.vistoriaId);
            return (
              <div key={i} className="px-4 py-3">
                <div className="flex flex-wrap items-end gap-3">
                  <label className="w-52"><span className="rotulo">Forma</span>
                    <select className="campo" value={p.tipo} onChange={(e) => setPag(i, { tipo: e.target.value })}>{TIPOS_PAGAMENTO.map((t) => <option key={t.valor} value={t.valor}>{t.nome}</option>)}</select></label>

                  {p.tipo === "TROCA" && (
                    <label className="min-w-64 flex-1"><span className="rotulo obrig">Vistoria do usado</span>
                      <select className="campo" value={p.vistoriaId ?? ""} onChange={(e) => { const v = vistorias.find((x) => x.id === e.target.value); setPag(i, { vistoriaId: e.target.value, ...(v?.valorAvaliado ? { valor: n2(v.valorAvaliado) } : {}) }); }}>
                        <option value="">Selecione a vistoria</option>
                        {vistorias.map((v) => <option key={v.id} value={v.id}>Nº {v.numero} · {v.titulo}{v.placa ? ` · ${v.placa}` : ""}{v.dono ? ` · ${v.dono}` : ""}{v.valorAvaliado ? ` · avaliado ${brl(v.valorAvaliado)}` : " · sem valor"}{v.situacao !== "CONCLUIDA" ? " (em avaliação)" : ""}</option>)}
                      </select></label>
                  )}

                  {p.tipo === "FINANCIAMENTO" && (<>
                    <label className="min-w-48 flex-1"><span className="rotulo obrig">Financeira</span>
                      <select className="campo" value={p.financeiraId ?? ""} onChange={(e) => setPag(i, { financeiraId: e.target.value, retorno: "", prazo: "", coeficiente: "" })}>
                        <option value="">Selecione</option>{financeiras.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
                      </select></label>
                    <label className="w-40"><span className="rotulo obrig">Retorno</span>
                      <select className="campo" value={p.retorno ?? ""} disabled={!fin} onChange={(e) => setPag(i, { retorno: e.target.value })}>
                        <option value="">Selecione</option>{fin?.retornos.map((x) => <option key={x.codigo} value={x.codigo}>{x.codigo} · {x.percentual.toLocaleString("pt-BR")}%</option>)}
                      </select></label>
                    <label className="w-32"><span className="rotulo obrig">Prazo</span>
                      <select className="campo" value={p.prazo ?? ""} disabled={!fin} onChange={(e) => setPag(i, { prazo: e.target.value })}>
                        <option value="">Selecione</option>{fin?.prazos.map((x) => <option key={x} value={x}>{x} meses</option>)}
                      </select></label>
                    {fin && p.retorno && p.prazo && coefTabela == null && (
                      <label className="w-32"><span className="rotulo">Coeficiente</span><input className="campo text-right" placeholder="0,00000" value={p.coeficiente ?? ""} onChange={(e) => setPag(i, { coeficiente: e.target.value })} /></label>
                    )}
                  </>)}

                  {p.tipo === "CARTAO_CREDITO" && (
                    <label className="w-28"><span className="rotulo">Parcelas</span>
                      <select className="campo" value={p.vezes ?? "1"} onChange={(e) => setPag(i, { vezes: e.target.value })}>{Array.from({ length: 24 }, (_, k) => k + 1).map((k) => <option key={k} value={k}>{k}x</option>)}</select></label>
                  )}

                  {!["TROCA", "FINANCIAMENTO"].includes(p.tipo) && (
                    <label className="min-w-48 flex-1"><span className="rotulo">Observação</span><input className="campo" value={p.observacao ?? ""} onChange={(e) => setPag(i, { observacao: e.target.value })} /></label>
                  )}

                  <label className="w-40"><span className="rotulo obrig">{p.tipo === "FINANCIAMENTO" ? "Valor financiado (R$)" : p.tipo === "TROCA" ? "Valor do usado (R$)" : "Valor (R$)"}</span>
                    <input className="campo text-right font-semibold" value={p.valor} onChange={(e) => setPag(i, { valor: e.target.value })} /></label>
                  <button type="button" className="btn-icone mb-0.5 text-red-600" title="Tirar esta forma" onClick={() => set("pagamentos", d.pagamentos.filter((_, j) => j !== i))}><Icone nome="excluir" size={13} /></button>
                </div>

                {p.tipo === "TROCA" && vis && (
                  <p className="mt-1.5 text-[12px] text-slate-600">
                    Vistoria nº {vis.numero}: avaliado em <b>{vis.valorAvaliado ? brl(vis.valorAvaliado) : "sem valor"}</b>{vis.valorFipe ? ` · FIPE ${brl(vis.valorFipe)}` : ""}
                    {vis.valorAvaliado && valor > vis.valorAvaliado ? <span className="text-red-700"> · a proposta paga {brl(valor - vis.valorAvaliado)} acima do avaliado</span> : null}
                    {" · "}<Link href={`/veiculos/vistorias/${vis.id}`} target="_blank" className="text-marca hover:underline">abrir vistoria</Link>
                  </p>
                )}
                {p.tipo === "TROCA" && !vis && <p className="mt-1.5 text-[12px] text-slate-500">O usado precisa de vistoria. <Link href="/veiculos/vistorias/adicionar" target="_blank" className="text-marca hover:underline">Cadastrar vistoria</Link> (abre em outra aba; depois recarregue esta tela).</p>}
                {calc && fin && ret && p.prazo && valor > 0 && (
                  <p className="mt-1.5 text-[12px] text-slate-600">
                    {calc.parcela != null ? <>Cliente paga <b>{p.prazo}x de {brl(calc.parcela)}</b> (total {brl(calc.totalCliente!)})</> : <span className="text-amber-700">Sem coeficiente na tabela para {p.retorno} em {p.prazo} meses: a parcela não foi calculada</span>}
                    {" · "}retorno da loja <b className="text-emerald-700">{brl(calc.valorRetorno)}</b> ({ret.percentual.toLocaleString("pt-BR")}%) · entra para a loja <b>{brl(calc.entraNaLoja)}</b>
                  </p>
                )}
              </div>
            );
          })}
          {!d.pagamentos.length && <p className="px-4 py-6 text-center text-[13px] text-slate-500">Nenhuma forma de pagamento. Use os botões abaixo.</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3">
          {TIPOS_PAGAMENTO.slice(0, 7).map((t) => <button type="button" key={t.valor} className="btn-sec" onClick={() => novoPagamento(t.valor)}><Icone nome={t.icone} size={13} /> {t.nome}</button>)}
          <button type="button" className="btn-sec" onClick={() => novoPagamento("OUTRO")}><Icone nome="mais" size={13} /> Outra</button>
          <div className="ml-auto text-right text-[13px]">
            <div>Pagamentos <b>{brl(soma)}</b> de <b>{brl(proposta)}</b></div>
            {proposta > 0 && <div className={Math.abs(falta) < 0.01 ? "font-semibold text-emerald-700" : "font-semibold text-red-700"}>{Math.abs(falta) < 0.01 ? "Fechou com a proposta" : falta > 0 ? `Faltam ${brl(falta)}` : `Sobram ${brl(-falta)}`}</div>}
          </div>
        </div>
      </Bloco>

      <Bloco icone="anotacoes" titulo={<><b>Observações</b> para o gerente</>}>
        <textarea className="campo min-h-20" value={d.observacoes} onChange={(e) => set("observacoes", e.target.value)} placeholder="Ex.: cliente tem pressa, concorrente ofereceu R$ X no usado, quer transferência inclusa" />
      </Bloco>

      <div className="sticky bottom-0 -mx-4 flex flex-wrap gap-2 border-t bg-white px-4 py-3 md:-mx-5 md:px-5">
        {r && !r.ok && <p className="w-full rounded bg-red-50 px-3 py-2 text-[13px] text-red-700">{r.mensagem}</p>}
        <div className="flex w-full flex-wrap gap-2">
          <Link href={id ? `/veiculos/negociacoes/${id}` : "/veiculos/negociacoes"} className="btn-sec">Cancelar</Link>
          <button className="btn-sec ml-auto" disabled={pendente}>Salvar rascunho</button>
          <button className="btn px-5" name="enviar" value="1" disabled={pendente}><Icone nome="envios" size={14} /> {pendente ? "Salvando..." : "Enviar para análise do gerente"}</button>
        </div>
      </div>
    </form>
  );
}
