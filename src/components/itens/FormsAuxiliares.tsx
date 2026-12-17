"use client";

import { useFormAcao } from "@/components/ui/useFormAcao";
import Link from "@/components/Link";
import { useState } from "react";
import Icone from "@/components/Icone";
import { Bloco, Campo } from "@/components/ui/Pagina";
import { preencherTabelaAcao, salvarEtiquetaAcao, salvarGradeAcao, salvarGrupoAcao, salvarTipoValorAcao, salvarUnidadeAcao, type Resultado } from "@/lib/itens/auxiliares";
import { PADROES_ETIQUETA, PAGINAS, paginaDe, tamanhoPagina, type MedidasEtiqueta } from "@/lib/itens/etiquetas";
import { lerNumero } from "@/lib/itens/tipos";
import { USOS_VALOR } from "@/lib/veiculos/negocio";

function Rodape({ r, pendente, voltar, editando }: { r: Resultado; pendente: boolean; voltar: string; editando: boolean }) {
  return (
    <>
      {r && !r.ok && <p className="w-full rounded bg-red-50 px-3 py-2 text-[13px] text-red-700">{r.mensagem}</p>}
      <div className="flex w-full gap-2"><Link href={voltar} className="btn-sec">Cancelar</Link><button className="btn ml-auto px-5" disabled={pendente}>{editando ? "Salvar" : "Cadastrar"}</button></div>
    </>
  );
}

export function FormGrupo({ g, grupos }: { g?: { id: string; nome: string; paiId: string | null }; grupos: { id: string; nome: string }[] }) {
  const [r, , pendente, formAcao] = useFormAcao<Resultado>(salvarGrupoAcao, null);
  return (
    <form {...formAcao} className="cartao mb-3 flex flex-wrap items-end gap-3 p-4">
      {g && <input type="hidden" name="id" value={g.id} />}
      <label className="min-w-64 flex-1"><span className="rotulo obrig">Nome</span><input name="nome" defaultValue={g?.nome} required autoFocus className="campo" /></label>
      <label className="min-w-64 flex-1"><span className="rotulo">Grupo pai</span>
        <select name="paiId" defaultValue={g?.paiId ?? ""} className="campo"><option value="">Nenhum</option>{grupos.filter((x) => x.id !== g?.id).map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}</select></label>
      <p className="w-full text-[12px] text-slate-500">Regras fiscais por grupo entram no módulo Fiscal.</p>
      <Rodape r={r} pendente={pendente} voltar="/grupos-produtos" editando={!!g} />
    </form>
  );
}

export function FormUnidade({ u }: { u?: { id: string; nome: string; sigla: string; padrao: boolean } }) {
  const [r, , pendente, formAcao] = useFormAcao<Resultado>(salvarUnidadeAcao, null);
  return (
    <form {...formAcao} className="cartao mb-3 flex flex-wrap items-end gap-3 p-4">
      {u && <input type="hidden" name="id" value={u.id} />}
      <label className="min-w-64 flex-1"><span className="rotulo obrig">Nome</span><input name="nome" defaultValue={u?.nome} required autoFocus className="campo" placeholder="Ex.: Metro" /></label>
      <label className="w-32"><span className="rotulo obrig">Sigla</span><input name="sigla" defaultValue={u?.sigla} required maxLength={6} className="campo uppercase" placeholder="MT" /></label>
      <label className="w-32"><span className="rotulo">Padrão</span><select name="padrao" defaultValue={u?.padrao ? "1" : "0"} className="campo"><option value="0">Não</option><option value="1">Sim</option></select></label>
      <Rodape r={r} pendente={pendente} voltar="/unidades" editando={!!u} />
    </form>
  );
}

/** Preenche o valor de todos os produtos numa tabela de uma vez (tabela nova nasce vazia). */
export function FormPreencherTabela({ t, outras, situacao, nova }: { t: { id: string; nome: string; lucro: number }; outras: { id: string; nome: string; padrao: boolean }[]; situacao: { produtos: number; comValor: number }; nova?: boolean }) {
  const [r, , pendente, formAcao] = useFormAcao<Resultado>(preencherTabelaAcao, null);
  const [base, setBase] = useState(outras.find((o) => o.padrao)?.id ?? outras[0]?.id ?? "CUSTO");
  const [pct, setPct] = useState("");
  const faltam = Math.max(0, situacao.produtos - situacao.comValor);
  const p = lerNumero(pct) ?? 0;
  return (
    <form {...formAcao} id="preencher">
      <input type="hidden" name="id" value={t.id} />
      <Bloco icone="valor" titulo={<>Preencher os <b>valores dos produtos</b> nesta tabela</>} subtitulo="Calcula o valor de todos os produtos de uma vez, sem abrir um por um.">
        {nova && <p className="mb-3 rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-[13px] text-emerald-900">Tabela <b>{t.nome}</b> criada. Ela ainda não tem valor em nenhum produto: preencha abaixo para ela aparecer no cadastro dos produtos e nas vendas.</p>}
        <p className="mb-3 text-[13px] text-slate-600">{situacao.comValor} de {situacao.produtos} produto(s) ativo(s) têm valor nesta tabela{faltam > 0 ? <>, <b className="text-amber-700">faltam {faltam}</b></> : null}.</p>
        <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Campo rotulo="Calcular a partir de" className="lg:col-span-2">
            <select name="base" value={base} onChange={(e) => setBase(e.target.value)} className="campo">
              {outras.map((o) => <option key={o.id} value={o.id}>Tabela {o.nome}{o.padrao ? " (padrão)" : ""}</option>)}
              <option value="CUSTO">Custo do produto + lucro desta tabela ({String(t.lucro).replace(".", ",")}%)</option>
            </select>
          </Campo>
          {base !== "CUSTO" && <Campo rotulo="Acréscimo ou desconto (%)"><input name="percentual" value={pct} onChange={(e) => setPct(e.target.value)} className="campo text-right" placeholder="Ex.: 8 ou -5" /></Campo>}
          <label className="flex items-center gap-2 pb-2 text-[13px]"><input type="checkbox" name="soVazios" value="1" defaultChecked /> Só produtos ainda sem valor nesta tabela</label>
        </div>
        <p className="mt-2 text-[12px] text-slate-500">{base === "CUSTO"
          ? <>Cada produto fica com o custo final mais {String(t.lucro).replace(".", ",")}% de lucro.</>
          : <>Exemplo: um produto de R$ 100,00 na tabela {outras.find((o) => o.id === base)?.nome} fica com R$ {(Math.round(100 * (1 + p / 100) * 100) / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2 })} nesta tabela. Use número negativo para desconto.</>}
          {" "}Desmarcando a caixa, quem já tem valor nesta tabela é recalculado também.</p>
        {r && <p className={`mt-3 rounded px-3 py-2 text-[13px] ${r.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-700"}`}>{r.mensagem}</p>}
        <div className="mt-3"><button className="btn" disabled={pendente}>{pendente ? "Preenchendo os produtos…" : "Preencher os produtos"}</button></div>
      </Bloco>
    </form>
  );
}

export function FormTipoValor({ t, lojas }: { t?: { id: string; nome: string; lucro: number; porRegras: boolean; padrao: boolean; lojas: string[]; uso: string; soAVista?: boolean }; lojas: { id: string; nome: string }[] }) {
  const [r, , pendente, formAcao] = useFormAcao<Resultado>(salvarTipoValorAcao, null);
  const marcadas = t?.lojas.length ? t.lojas : lojas.map((l) => l.id);
  return (
    <form {...formAcao}>
      {t && <input type="hidden" name="id" value={t.id} />}
      <Bloco icone="valor" titulo={<>Informe os <b>dados</b> do valor de venda</>}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Campo rotulo="Nome" obrigatorio className="lg:col-span-2"><input name="nome" defaultValue={t?.nome} required autoFocus className="campo" placeholder="Ex.: Atacado" /></Campo>
          <Campo rotulo="Lucro (%)"><input name="lucro" defaultValue={t ? String(t.lucro).replace(".", ",") : ""} className="campo text-right" /></Campo>
          <Campo rotulo="Forma de utilização">
            <select name="porRegras" defaultValue={t?.porRegras ? "1" : "0"} className="campo"><option value="0">Ilimitada</option><option value="1">Através de regras</option></select>
          </Campo>
          <Campo rotulo="Padrão">
            <select name="padrao" defaultValue={t?.padrao ? "1" : "0"} className="campo"><option value="0">Não</option><option value="1">Sim: é o preço usado nas vendas, OS e PDV</option></select>
          </Campo>
          <Campo rotulo="Usar como tabela de" className="lg:col-span-2">
            <select name="uso" defaultValue={t?.uso ?? ""} className="campo">{USOS_VALOR.map((u) => <option key={u.valor} value={u.valor}>{u.nome}</option>)}</select>
          </Campo>
          <Campo rotulo="Formas de pagamento aceitas" className="lg:col-span-2">
            <select name="soAVista" defaultValue={t?.soAVista ? "1" : "0"} className="campo">
              <option value="0">Todas</option>
              <option value="1">Só Pix, dinheiro e débito (formas com preço à vista)</option>
            </select>
          </Campo>
          <p className="text-[12px] text-slate-500 lg:col-span-2">Tabela que só aceita Pix, dinheiro e débito (ex.: Revenda): se a venda tiver outra forma de pagamento, os produtos dela passam para a tabela parcelada. As formas que contam são as marcadas com &quot;preço à vista&quot; em Financeiro › Formas de pagamento. A tabela de uso à vista já funciona assim.</p>
          <p className="self-end text-[12px] text-slate-500 lg:col-span-2">Basta criar uma das duas: a tabela padrão faz o papel da outra. Nas vendas, Pix, débito e dinheiro usam o preço à vista e as outras formas o parcelado, e a lista de produtos mostra os dois preços.</p>
        </div>
      </Bloco>
      <Bloco icone="lojas" titulo={<>Selecione as <b>lojas</b></>} subtitulo="Selecione ao menos uma loja">
        <div className="grid gap-2 sm:grid-cols-3">
          {lojas.map((l) => <label key={l.id} className="flex items-center gap-2 rounded border border-slate-200 p-3 text-[13px] uppercase"><input type="checkbox" name="lojas" value={l.id} defaultChecked={marcadas.includes(l.id)} /> <b>{l.nome}</b></label>)}
        </div>
      </Bloco>
      <div className="sticky bottom-0 -mx-4 flex flex-wrap gap-2 border-t bg-white px-4 py-3 md:-mx-5 md:px-5"><Rodape r={r} pendente={pendente} voltar="/valores-venda" editando={!!t} /></div>
    </form>
  );
}

export function FormGrade({ g }: { g?: { id: string; nome: string; variacoes: string[] } }) {
  const [r, , pendente, formAcao] = useFormAcao<Resultado>(salvarGradeAcao, null);
  const [vs, setVs] = useState(g?.variacoes.length ? g.variacoes : [""]);
  return (
    <form {...formAcao}>
      {g && <input type="hidden" name="id" value={g.id} />}
      <Bloco icone="editar" titulo={<>Informe o <b>nome</b> da grade</>}>
        <input name="nome" defaultValue={g?.nome} required autoFocus className="campo max-w-md" placeholder="Ex.: Tamanho" />
      </Bloco>
      <Bloco icone="lista" titulo={<>Cadastre as <b>variações</b> da grade</>}>
        {vs.map((v, i) => (
          <div key={i} className="mb-2 flex max-w-md items-center gap-2">
            <input name="variacao" value={v} onChange={(e) => setVs(vs.map((x, j) => (j === i ? e.target.value : x)))} className="campo" placeholder={`Variação ${i + 1}`} />
            <button type="button" className="btn-icone text-red-600" disabled={vs.length === 1} onClick={() => setVs(vs.filter((_, j) => j !== i))}><Icone nome="excluir" size={13} /></button>
          </div>
        ))}
        <button type="button" className="btn-sec" onClick={() => setVs([...vs, ""])}><Icone nome="mais" size={14} /> Adicionar variação</button>
      </Bloco>
      <div className="sticky bottom-0 -mx-4 flex flex-wrap gap-2 border-t bg-white px-4 py-3 md:-mx-5 md:px-5"><Rodape r={r} pendente={pendente} voltar="/grades" editando={!!g} /></div>
    </form>
  );
}

type Etiqueta = MedidasEtiqueta & { id?: string; nome: string; padrao: string; mostrarNome: boolean; mostrarPreco: boolean; mostrarCodigo: boolean; mostrarBarras: boolean };
const fmt = (v: number) => String(v).replace(".", ",");

/** Miniatura da folha com as etiquetas posicionadas (escala em px por cm). */
export function PreviaFolha({ m, escala = 12 }: { m: MedidasEtiqueta; escala?: number }) {
  const { largura: larg, altura: alt } = tamanhoPagina(m);
  const cabe = m.margemLateral + m.colunas * m.largura + (m.colunas - 1) * m.distHorizontal <= larg + 0.01 && m.margemSuperior + m.linhas * m.altura + (m.linhas - 1) * m.distVertical <= alt + 0.01;
  return (
    <div>
      <div className="relative mx-auto border border-slate-300 bg-white shadow" style={{ width: larg * escala, height: alt * escala }}>
        {Array.from({ length: Math.min(m.linhas, 60) }).flatMap((_, l) => Array.from({ length: Math.min(m.colunas, 20) }).map((__, c) => (
          <div key={`${l}-${c}`} className="absolute rounded-[2px] border border-marca/60 bg-marca/10"
            style={{ left: (m.margemLateral + c * (m.largura + m.distHorizontal)) * escala, top: (m.margemSuperior + l * (m.altura + m.distVertical)) * escala, width: m.largura * escala, height: m.altura * escala }} />
        )))}
      </div>
      <p className={`mt-2 text-center text-[12px] ${cabe ? "text-slate-500" : "font-semibold text-red-600"}`}>
        {cabe ? `${m.colunas * m.linhas} etiquetas por folha · ${fmt(m.largura)} × ${fmt(m.altura)} cm` : "As etiquetas não cabem na página: revise as medidas"}
      </p>
    </div>
  );
}

export function FormEtiqueta({ e }: { e?: Etiqueta }) {
  const [r, , pendente, formAcao] = useFormAcao<Resultado>(salvarEtiquetaAcao, null);
  const [d, setD] = useState<Etiqueta>(e ? { ...e, pagina: paginaDe(e.pagina).chave } : { nome: "", padrao: "Personalizado", ...PADROES_ETIQUETA[0].medidas, mostrarNome: true, mostrarPreco: true, mostrarCodigo: true, mostrarBarras: true });
  const [txt, setTxt] = useState<Record<string, string>>(() => Object.fromEntries((["altura", "largura", "colunas", "linhas", "margemSuperior", "margemLateral", "distVertical", "distHorizontal"] as const).map((k) => [k, fmt(d[k])])));
  const med = (k: keyof MedidasEtiqueta) => ({
    name: k, className: "campo text-right", value: txt[k], required: true,
    onChange: (ev: React.ChangeEvent<HTMLInputElement>) => { setTxt({ ...txt, [k]: ev.target.value }); const n = lerNumero(ev.target.value); if (n != null) setD({ ...d, [k]: n }); },
  });
  const aplicarPadrao = (nome: string) => {
    const p = PADROES_ETIQUETA.find((x) => x.nome === nome);
    if (!p) { setD({ ...d, padrao: "Personalizado" }); return; }
    setD({ ...d, ...p.medidas, padrao: p.nome, nome: d.nome || p.nome });
    setTxt(Object.fromEntries(Object.entries(p.medidas).filter(([k]) => k !== "pagina").map(([k, v]) => [k, fmt(v as number)])));
  };
  const chk = (k: "mostrarNome" | "mostrarPreco" | "mostrarCodigo" | "mostrarBarras", rot: string) => (
    <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={d[k]} onChange={(ev) => setD({ ...d, [k]: ev.target.checked })} /> {rot}<input type="hidden" name={k} value={d[k] ? "1" : "0"} /></label>
  );
  return (
    <form {...formAcao}>
      {e?.id && <input type="hidden" name="id" value={e.id} />}
      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <div>
          <Bloco icone="etiqueta" titulo={<>Informe o <b>modelo</b> da etiqueta</>}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Campo rotulo="Padrão da etiqueta">
                <select name="padrao" className="campo" value={d.padrao} onChange={(ev) => aplicarPadrao(ev.target.value)}>
                  <option>Personalizado</option>{PADROES_ETIQUETA.map((p) => <option key={p.nome}>{p.nome}</option>)}
                </select>
              </Campo>
              <Campo rotulo="Nome da etiqueta" obrigatorio><input name="nome" className="campo" required value={d.nome} onChange={(ev) => setD({ ...d, nome: ev.target.value })} /></Campo>
            </div>
          </Bloco>
          <Bloco icone="ajustes" titulo={<>Defina as <b>dimensões</b> da etiqueta e da página</>}>
            <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <Campo rotulo="Altura (cm)" obrigatorio><input {...med("altura")} /></Campo>
              <Campo rotulo="Largura (cm)" obrigatorio><input {...med("largura")} /></Campo>
              <Campo rotulo="Tamanho da página">
                <select name="pagina" className="campo" value={d.pagina} onChange={(ev) => setD({ ...d, pagina: ev.target.value })}>{PAGINAS.map((p) => <option key={p.chave} value={p.chave}>{p.rotulo}</option>)}</select>
              </Campo>
              <Campo rotulo="Colunas na página" obrigatorio><input {...med("colunas")} /></Campo>
              <Campo rotulo="Linhas na página" obrigatorio><input {...med("linhas")} /></Campo>
            </div>
          </Bloco>
          <Bloco icone="filtro" titulo={<>Ajuste as <b>margens e o espaçamento</b></>} subtitulo="Medidas em centímetros. A distância é o espaço entre uma etiqueta e a próxima.">
            <div className="grid gap-3 sm:grid-cols-4">
              <Campo rotulo="Margem superior" obrigatorio><input {...med("margemSuperior")} /></Campo>
              <Campo rotulo="Margem lateral" obrigatorio><input {...med("margemLateral")} /></Campo>
              <Campo rotulo="Distância vertical" obrigatorio><input {...med("distVertical")} /></Campo>
              <Campo rotulo="Distância horizontal" obrigatorio><input {...med("distHorizontal")} /></Campo>
            </div>
          </Bloco>
          <Bloco icone="imprimir" titulo={<>Configure a <b>impressão</b></>} subtitulo="O que aparece em cada etiqueta.">
            <div className="flex flex-wrap gap-5">{chk("mostrarNome", "Nome do produto")}{chk("mostrarPreco", "Valor de venda")}{chk("mostrarCodigo", "Código interno")}{chk("mostrarBarras", "Código de barras")}</div>
          </Bloco>
        </div>
        <div className="lg:sticky lg:top-16 lg:h-fit">
          <Bloco icone="olho" titulo={<><b>Pré-visualização</b> da folha</>}><PreviaFolha m={d} /></Bloco>
        </div>
      </div>
      <div className="sticky bottom-0 -mx-4 flex flex-wrap gap-2 border-t bg-white px-4 py-3 md:-mx-5 md:px-5"><Rodape r={r} pendente={pendente} voltar="/etiquetas" editando={!!e?.id} /></div>
    </form>
  );
}
