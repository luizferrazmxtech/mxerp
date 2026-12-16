"use client";

import { useState } from "react";
import Link from "@/components/Link";
import Icone from "@/components/Icone";
import { Bloco, Campo } from "@/components/ui/Pagina";
import { useFormAcao } from "@/components/ui/useFormAcao";
import BuscaPessoa from "@/components/orcamentos/BuscaPessoa";
import { Fotos } from "@/components/itens/AbasVerticais";
import { salvarVistoriaAcao, type Resultado } from "@/lib/veiculos/acoes";
import { ESTADOS_VISTORIA, GRUPOS_VISTORIA, resumoVistoria, type DadosVistoria, type EstadoVistoria, type ItemVistoria } from "@/lib/veiculos/negocio";
import { CAMBIOS, COMBUSTIVEIS, TIPOS_VEICULO } from "@/lib/veiculos/tipos";
import { lerNumero } from "@/lib/itens/tipos";

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Vistoria do usado na troca: dados do veículo, itens avaliados (OK, atenção, problema) com custo de reparo e o valor avaliado. */
export default function FormVistoria({ inicial, id, cliente, fotos: fotosIniciais, travada }: {
  inicial: DadosVistoria; id?: string; cliente?: { id: string; nome: string } | null; fotos: string[]; travada?: boolean;
}) {
  const [r, , pendente, formAcao] = useFormAcao<Resultado>(salvarVistoriaAcao, null);
  const [d, setD] = useState(inicial);
  const [fotos, setFotos] = useState(fotosIniciais);
  const [removidas, setRemovidas] = useState<string[]>([]);
  const set = <K extends keyof DadosVistoria>(k: K, v: DadosVistoria[K]) => setD((x) => ({ ...x, [k]: v }));
  const setItem = (chave: string, p: Partial<ItemVistoria>) => setD((x) => ({ ...x, itens: x.itens.map((i) => (i.chave === chave ? { ...i, ...p } : i)) }));
  const item = (chave: string) => d.itens.find((i) => i.chave === chave) ?? { chave, estado: "" as EstadoVistoria, obs: "", custo: "" };
  const resumo = resumoVistoria(d.itens);
  const fipe = lerNumero(d.valorFipe) ?? 0, avaliado = lerNumero(d.valorAvaliado) ?? 0, pretendido = lerNumero(d.valorPretendido) ?? 0;
  const referencia = fipe > 0 ? Math.max(0, fipe - resumo.reparos) : 0;
  const txt = (k: keyof DadosVistoria, extra = "") => ({ className: `campo ${extra}`, value: d[k] as string, onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(k, e.target.value as never) });

  return (
    <form {...formAcao}>
      <input type="hidden" name="dados" value={JSON.stringify({ ...d, id })} />
      <input type="hidden" name="ordemFotos" value={fotos.join(",")} />
      {removidas.map((x) => <input key={x} type="hidden" name="removerFoto" value={x} />)}

      <Bloco icone="pessoa" titulo={<>Quem está <b>oferecendo</b> o veículo</>} subtitulo="Cliente já cadastrado ou só o nome e o telefone">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Campo rotulo="Cliente cadastrado" className="lg:col-span-2"><BuscaPessoa papel="cliente" inicial={cliente ?? null} onEscolher={(p) => set("clienteId", p?.id ?? "")} placeholder="Digite para buscar o cliente" /></Campo>
          <Campo rotulo="Ou nome do proprietário"><input {...txt("proprietario")} /></Campo>
          <Campo rotulo="Telefone"><input {...txt("telefone")} /></Campo>
        </div>
      </Bloco>

      <Bloco icone="veiculo" titulo={<>Dados do <b>veículo</b> avaliado</>}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Campo rotulo="Marca" obrigatorio><input {...txt("marca")} placeholder="Ex.: Chevrolet" /></Campo>
          <Campo rotulo="Modelo" obrigatorio><input {...txt("modelo")} placeholder="Ex.: Onix" /></Campo>
          <Campo rotulo="Versão" className="lg:col-span-2"><input {...txt("versao")} placeholder="Ex.: 1.0 LT Turbo" /></Campo>
          <Campo rotulo="Tipo"><select className="campo" value={d.tipo} onChange={(e) => set("tipo", e.target.value)}>{TIPOS_VEICULO.map((t) => <option key={t.valor} value={t.valor}>{t.nome}</option>)}</select></Campo>
          <div className="grid grid-cols-2 gap-2">
            <Campo rotulo="Ano fabricação"><input {...txt("anoFabricacao")} inputMode="numeric" /></Campo>
            <Campo rotulo="Ano modelo"><input {...txt("anoModelo")} inputMode="numeric" /></Campo>
          </div>
          <Campo rotulo="Placa"><input {...txt("placa", "uppercase")} placeholder="ABC1D23" /></Campo>
          <Campo rotulo="Quilometragem"><input {...txt("km", "text-right")} inputMode="numeric" /></Campo>
          <Campo rotulo="Cor"><input {...txt("cor")} /></Campo>
          <Campo rotulo="Combustível"><select className="campo" value={d.combustivel} onChange={(e) => set("combustivel", e.target.value)}><option value="">Selecione</option>{COMBUSTIVEIS.map((t) => <option key={t.valor} value={t.valor}>{t.nome}</option>)}</select></Campo>
          <Campo rotulo="Câmbio"><select className="campo" value={d.cambio} onChange={(e) => set("cambio", e.target.value)}><option value="">Selecione</option>{CAMBIOS.map((t) => <option key={t.valor} value={t.valor}>{t.nome}</option>)}</select></Campo>
          <Campo rotulo="Data da vistoria"><input type="date" {...txt("data")} /></Campo>
          <Campo rotulo="Chassi" className="lg:col-span-2"><input {...txt("chassi", "uppercase")} /></Campo>
          <Campo rotulo="RENAVAM"><input {...txt("renavam")} inputMode="numeric" /></Campo>
        </div>
      </Bloco>

      <Bloco icone="vistoria" titulo={<><b>Itens</b> da vistoria</>} subtitulo="Marque o estado de cada item; no que precisar de reparo, anote o que é e quanto custa" corpo="p-0"
        acoes={<div className="flex flex-wrap items-center justify-end gap-1.5 text-[12px]">
          <span className="rounded border border-emerald-300 bg-emerald-50 px-1.5 py-px font-semibold text-emerald-700">{resumo.OK} OK</span>
          <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-px font-semibold text-amber-700">{resumo.ATENCAO} atenção</span>
          <span className="rounded border border-red-300 bg-red-50 px-1.5 py-px font-semibold text-red-700">{resumo.PROBLEMA} problema</span>
          <span className="text-slate-500">{resumo.OK + resumo.ATENCAO + resumo.PROBLEMA + resumo.NA} de {resumo.total} marcados</span>
          {resumo.nota != null && <span className="rounded bg-tinta px-2 py-px font-semibold text-white">Nota {resumo.nota.toLocaleString("pt-BR", { minimumFractionDigits: 1 })}</span>}
        </div>}>
        {GRUPOS_VISTORIA.map((g) => (
          <div key={g.grupo} className="border-b border-slate-200 last:border-b-0">
            <div className="flex items-center gap-2 bg-slate-50 px-4 py-1.5 text-[12px] font-semibold uppercase text-slate-600">
              <Icone nome={g.icone} size={13} /> {g.grupo}
              <button type="button" className="ml-auto text-[11px] font-normal normal-case text-marca hover:underline" onClick={() => setD((x) => ({ ...x, itens: x.itens.map((i) => (g.itens.some((y) => y.chave === i.chave) && !i.estado ? { ...i, estado: "OK" } : i)) }))}>marcar os em branco como OK</button>
            </div>
            {g.itens.map((it) => {
              const v = item(it.chave);
              const reparo = v.estado === "ATENCAO" || v.estado === "PROBLEMA";
              return (
                <div key={it.chave} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-slate-100 px-4 py-1.5">
                  <div className="min-w-56 flex-1 text-[13px]">{it.nome}{it.dica && <span className="ml-1 text-[11px] text-slate-500">({it.dica})</span>}</div>
                  <div className="flex overflow-hidden rounded border border-slate-300">
                    {ESTADOS_VISTORIA.map((e) => (
                      <button type="button" key={e.valor} aria-pressed={v.estado === e.valor} title={`${it.nome}: ${e.nome}`}
                        className={`border-l border-slate-300 px-2.5 py-1 text-[12px] first:border-l-0 ${v.estado === e.valor ? e.classe : "bg-white text-slate-600 hover:bg-slate-50"}`}
                        onClick={() => setItem(it.chave, { estado: v.estado === e.valor ? "" : e.valor })}>{e.nome}</button>
                    ))}
                  </div>
                  <input className="campo w-full sm:w-64" placeholder={reparo ? "O que precisa fazer" : "Observação"} value={v.obs} onChange={(e) => setItem(it.chave, { obs: e.target.value })} aria-label={`Observação: ${it.nome}`} />
                  <input className={`campo w-28 text-right ${reparo ? "" : "opacity-50"}`} placeholder="Reparo R$" value={v.custo} onChange={(e) => setItem(it.chave, { custo: e.target.value })} aria-label={`Custo do reparo: ${it.nome}`} />
                </div>
              );
            })}
          </div>
        ))}
      </Bloco>

      <Bloco icone="valor" titulo={<><b>Avaliação</b> do veículo</>} subtitulo="O valor avaliado é quanto a loja paga pelo usado na troca">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Campo rotulo="Código FIPE"><input {...txt("codigoFipe")} /></Campo>
          <Campo rotulo="Valor da tabela FIPE (R$)"><input {...txt("valorFipe", "text-right")} /></Campo>
          <Campo rotulo="Quanto o cliente pede (R$)"><input {...txt("valorPretendido", "text-right")} /></Campo>
          <Campo rotulo="Reparos estimados (R$)"><input className="campo text-right" readOnly value={resumo.reparos.toLocaleString("pt-BR", { minimumFractionDigits: 2 })} /></Campo>
          <Campo rotulo="Valor avaliado (R$)" obrigatorio={d.concluida}><input {...txt("valorAvaliado", "text-right text-[15px] font-semibold")} /></Campo>
          <div className="self-end text-[12px] text-slate-600 lg:col-span-3">
            {referencia > 0 && <div>Referência: FIPE {brl(fipe)} menos reparos {brl(resumo.reparos)} = <b>{brl(referencia)}</b>. Tire ainda a margem que a loja quer na revenda.</div>}
            {avaliado > 0 && fipe > 0 && <div>O valor avaliado é <b>{((avaliado / fipe) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}% da FIPE</b>{pretendido > 0 && <>, {avaliado >= pretendido ? "igual ou acima do" : `${brl(pretendido - avaliado)} abaixo do`} que o cliente pede</>}.</div>}
          </div>
          <Campo rotulo="Observações" className="sm:col-span-2 lg:col-span-4"><textarea className="campo min-h-16" value={d.observacoes} onChange={(e) => set("observacoes", e.target.value)} /></Campo>
        </div>
        <label className="mt-3 flex items-center gap-2 rounded border border-slate-200 px-3 py-2 text-[13px]">
          <input type="checkbox" checked={d.concluida} onChange={(e) => set("concluida", e.target.checked)} />
          <span><b>Vistoria concluída.</b> Só a vistoria concluída, com valor avaliado, entra em proposta enviada para a análise do gerente.</span>
        </label>
      </Bloco>

      <Bloco icone="foto" titulo={<><b>Fotos</b> da vistoria</>} subtitulo="Avarias, painel com a quilometragem, pneus, documento">
        <Fotos existentes={fotos} url={(f) => `/api/cadastros/anexo/${f}`} onOrdem={setFotos} onRemover={(f) => { setFotos(fotos.filter((x) => x !== f)); setRemovidas((x) => [...x, f]); }} />
      </Bloco>

      <div className="sticky bottom-0 -mx-4 flex flex-wrap gap-2 border-t bg-white px-4 py-3 md:-mx-5 md:px-5">
        {r && !r.ok && <p className="w-full rounded bg-red-50 px-3 py-2 text-[13px] text-red-700">{r.mensagem}</p>}
        <div className="flex w-full gap-2">
          <Link href="/veiculos/vistorias" className="btn-sec">Voltar</Link>
          {!travada && <button className="btn ml-auto px-5" disabled={pendente}>{pendente ? "Salvando..." : id ? "Salvar vistoria" : "Cadastrar vistoria"}</button>}
        </div>
      </div>
    </form>
  );
}
