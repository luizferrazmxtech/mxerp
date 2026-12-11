"use client";

import { useState } from "react";
import Link from "@/components/Link";
import Icone from "@/components/Icone";
import BotaoAcao from "@/components/ui/BotaoAcao";
import { useFormAcao } from "@/components/ui/useFormAcao";
import { desfazerEtapaAcao, emitirNotaEtapaAcao, faturarEtapaAcao, type Resultado } from "@/lib/os/acoes";
import { gerarParcelas } from "@/lib/orcamentos/tipos";

export type EtapaTela = {
  numero: number; nome: string | null; faturada: boolean; faturadaEm: string | null; usuarioNome: string | null; empresaServicos: string | null;
  totalProdutos: number; totalServicos: number; desconto: number; total: number; produtos: number; servicos: number; contas: number; recebidas: number;
  notas: { id: string; rotulo: string; status: string; modelo: string }[];
};

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const hoje = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const STATUS_ATIVO = ["AUTORIZADA", "ENVIADA"];

/** Faturar uma etapa: empresa dos serviços, forma, parcelas e 1º vencimento (com a prévia das parcelas). */
function FormFaturar({ osId, etapa, empresas, empresaPadrao, formas, fechar }: {
  osId: string; etapa: EtapaTela; empresas: { id: string; nome: string }[]; empresaPadrao: string; formas: { id: string; nome: string }[]; fechar: () => void;
}) {
  const [r, , pendente, form] = useFormAcao<Resultado>(faturarEtapaAcao, null);
  const [n, setN] = useState("1");
  const [venc, setVenc] = useState(hoje());
  const [intervalo, setIntervalo] = useState("30");
  const previa = gerarParcelas(etapa.total, Math.max(1, Math.trunc(Number(n)) || 1), venc || hoje(), Math.trunc(Number(intervalo)) || 30, "");
  if (r?.ok) return <div className="rounded bg-emerald-50 px-3 py-2 text-[13px] text-emerald-800">{r.mensagem} <button type="button" className="ml-2 underline" onClick={fechar}>Fechar</button></div>;
  return (
    <form {...form} className="space-y-3 rounded border border-marca/30 bg-teal-50/40 p-3 text-[13px]">
      <input type="hidden" name="id" value={osId} />
      <input type="hidden" name="etapa" value={etapa.numero} />
      <div className="font-semibold">Faturar a etapa {etapa.numero}: {brl(etapa.total)}</div>
      <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label><span className="rotulo">Nome da etapa</span><input name="nome" className="campo" placeholder="Ex.: Mão de obra (entrada)" defaultValue={etapa.nome ?? ""} /></label>
        {empresas.length > 1 && etapa.totalServicos > 0 && (
          <label><span className="rotulo">Faturar os serviços por</span>
            <select name="empresaServicosId" className="campo" defaultValue={empresaPadrao}>
              <option value="">{empresas[0].nome} (a mesma da OS)</option>
              {empresas.slice(1).map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}
            </select></label>
        )}
        <label><span className="rotulo">Forma de pagamento</span>
          <select name="formaPagamentoId" className="campo"><option value="">Selecione</option>{formas.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}</select></label>
        <label><span className="rotulo obrig">Nº de parcelas</span><input name="parcelas" className="campo text-right" value={n} onChange={(e) => setN(e.target.value.replace(/\D/g, ""))} /></label>
        <label><span className="rotulo obrig">Vencimento da 1ª parcela</span><input type="date" name="vencimento" className="campo" value={venc} onChange={(e) => setVenc(e.target.value)} /></label>
        <label><span className="rotulo">Intervalo (dias)</span><input name="intervalo" className="campo text-right" value={intervalo} onChange={(e) => setIntervalo(e.target.value.replace(/\D/g, ""))} /></label>
      </div>
      <div className="flex flex-wrap gap-2 text-[12px] text-slate-600">
        {previa.map((p, i) => <span key={i} className="rounded border bg-white px-2 py-1">{i + 1}/{previa.length} · {p.vencimento.split("-").reverse().join("/")} · <b>{brl(Number(p.valor.replace(",", ".")))}</b></span>)}
      </div>
      <p className="text-[12px] text-slate-500">As parcelas viram contas a receber agora (com boleto, se a forma emitir boleto do Inter). Peças e serviços da etapa ficam travados no formulário da OS. O pagamento da OS passa a ser só do que falta, na conclusão.</p>
      {r && !r.ok && <div className="rounded bg-red-50 px-3 py-2 text-red-700">{r.mensagem}</div>}
      <div className="flex gap-2"><button type="button" className="btn-sec" onClick={fechar}>Cancelar</button><button className="btn" disabled={pendente}>{pendente ? "Faturando…" : "Faturar etapa"}</button></div>
    </form>
  );
}

/** Aba Etapas da OS: o que cada etapa fatura, o que já foi faturado e o que fica para a conclusão. */
export default function EtapasOs({ osId, etapas, conclusao, faturado, total, empresas, empresaPadrao, formas, podeFaturar, podeNotas, base }: {
  osId: string; etapas: EtapaTela[]; conclusao: { total: number; totalProdutos: number; totalServicos: number }; faturado: number; total: number;
  empresas: { id: string; nome: string }[]; empresaPadrao: string; formas: { id: string; nome: string }[]; podeFaturar: boolean; podeNotas: boolean; base: string;
}) {
  const [aberta, setAberta] = useState<number | null>(null);
  return (
    <div className="space-y-3">
      <div className="cartao grid gap-3 p-4 text-[13px] sm:grid-cols-3">
        <div><div className="text-slate-500">Total da OS</div><div className="text-[18px] font-semibold">{brl(total)}</div></div>
        <div><div className="text-slate-500">Faturado nas etapas</div><div className="text-[18px] font-semibold text-emerald-700">{brl(faturado)}</div></div>
        <div><div className="text-slate-500">Falta faturar (na conclusão)</div><div className="text-[18px] font-semibold text-marca">{brl(conclusao.total)}</div></div>
      </div>
      <div className="cartao overflow-x-auto">
        <table className="tabela">
          <thead><tr><th className="min-w-56">Etapa</th><th className="text-right">Peças</th><th className="text-right">Serviços</th><th className="text-right">Desconto</th><th className="text-right">Total</th><th className="min-w-44">Situação</th><th className="w-64"></th></tr></thead>
          <tbody>
            {etapas.map((e) => {
              const nfse = e.notas.find((x) => x.modelo === "NFSE" && STATUS_ATIVO.includes(x.status));
              const nfe = e.notas.find((x) => x.modelo === "NFE" && STATUS_ATIVO.includes(x.status));
              return [
                <tr key={e.numero}>
                  <td><b>Etapa {e.numero}</b>{e.nome && <span className="text-slate-600"> · {e.nome}</span>}
                    <span className="block text-[11px] text-slate-500">{[e.produtos && `${e.produtos} peça(s)`, e.servicos && `${e.servicos} serviço(s)`].filter(Boolean).join(" e ") || "sem itens"}{e.empresaServicos && e.totalServicos > 0 ? ` · serviços pela ${e.empresaServicos}` : ""}</span></td>
                  <td className="text-right">{brl(e.totalProdutos)}</td><td className="text-right">{brl(e.totalServicos)}</td><td className="text-right">{e.desconto ? brl(e.desconto) : "—"}</td>
                  <td className="text-right font-semibold">{brl(e.total)}</td>
                  <td>{e.faturada
                    ? <><span className="pilula border-emerald-300 bg-emerald-50 text-emerald-700">Faturada</span>
                      <span className="block text-[11px] text-slate-500">{e.faturadaEm}{e.usuarioNome ? ` por ${e.usuarioNome}` : ""} · {e.recebidas}/{e.contas} parcela(s) recebida(s)</span>
                      {e.notas.map((x) => <Link key={x.id} href={`/fiscal/${x.id}`} className="block text-[11px] text-marca hover:underline">{x.rotulo} ({x.status.toLowerCase()})</Link>)}</>
                    : <span className="pilula border-orange-300 bg-orange-50 text-orange-700">A faturar</span>}</td>
                  <td className="text-right">
                    <div className="flex flex-wrap justify-end gap-1">
                      {!e.faturada && podeFaturar && e.total > 0 && <button type="button" className="btn py-1" onClick={() => setAberta(aberta === e.numero ? null : e.numero)}><Icone nome="dinheiro" size={14} /> Faturar etapa</button>}
                      {e.faturada && <Link href={`${base}?aba=pagamento`} className="btn-sec py-1">Contas</Link>}
                      {e.faturada && podeNotas && e.servicos > 0 && !nfse && <BotaoAcao className="btn-sec py-1" icone="notas" acao={emitirNotaEtapaAcao.bind(null, osId, e.numero, "NFSE")} confirmar={`Emitir a NFS-e da etapa ${e.numero}${e.empresaServicos ? ` pela ${e.empresaServicos}` : ""}?`}>NFS-e</BotaoAcao>}
                      {e.faturada && podeNotas && e.produtos > 0 && !nfe && <BotaoAcao className="btn-sec py-1" icone="notas" acao={emitirNotaEtapaAcao.bind(null, osId, e.numero, "NFE")} confirmar={`Emitir a NF-e das peças da etapa ${e.numero}?`}>NF-e</BotaoAcao>}
                      {e.faturada && podeFaturar && <BotaoAcao className="btn-sec py-1 text-red-700" icone="excluir" acao={desfazerEtapaAcao.bind(null, osId, e.numero)} confirmar={`Desfazer o faturamento da etapa ${e.numero}? As contas a receber dela (em aberto) são apagadas e os itens voltam a poder ser alterados.`}>Desfazer</BotaoAcao>}
                    </div>
                  </td>
                </tr>,
                aberta === e.numero && !e.faturada && <tr key={`${e.numero}-f`}><td colSpan={7}><FormFaturar osId={osId} etapa={e} empresas={empresas} empresaPadrao={empresaPadrao} formas={formas} fechar={() => setAberta(null)} /></td></tr>,
              ];
            })}
            <tr className="bg-slate-50">
              <td><b>Conclusão</b><span className="block text-[11px] text-slate-500">Itens sem etapa (e de etapa não faturada), frete e outros</span></td>
              <td className="text-right">{brl(conclusao.totalProdutos)}</td><td className="text-right">{brl(conclusao.totalServicos)}</td><td></td>
              <td className="text-right font-semibold">{brl(conclusao.total)}</td>
              <td colSpan={2} className="text-[12px] text-slate-600">Faturada quando a OS for para uma situação que lança o financeiro, com o pagamento definido na OS.</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="px-1 text-[12px] text-slate-500">Para mudar a etapa dos itens, use Editar OS › Faturar por etapas (coluna Etapa nos produtos e serviços).</p>
    </div>
  );
}
