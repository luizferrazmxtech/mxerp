"use client";

import { useEffect, useState } from "react";
import { useFormAcao } from "@/components/ui/useFormAcao";
import type { Resultado } from "@/lib/marketplaces/acoes";
import { atributosCanalAcao, categoriasCanalAcao, publicarCanalAcao } from "@/lib/marketplaces/motor/acoes";
import type { AtributoNorm, CategoriaNorm } from "@/lib/marketplaces/motor/adaptador";
import type { ProdutoParaPublicar } from "@/lib/marketplaces/motor/anuncios";
import { corMargem } from "@/lib/marketplaces/custosCalc";
import { CANAIS, custosCanal, noCanal, precoParaMargemCanal, type CanalMotor, type FaixaTarifa } from "@/lib/marketplaces/motor/canais";
import { Bloco, Campo } from "@/components/ui/Pagina";
import { BarraCarregando } from "@/components/ui/BarraCarregando";
import Link from "@/components/Link";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const num = (s: string) => Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s) || 0;

type Fixos = { impostoPct: number; embalagem: number; outrosPct: number; faixas: FaixaTarifa[]; extra: number };

/** Revisar e publicar um produto num marketplace do motor: categoria sugerida, atributos da categoria e a margem na hora. */
export default function FormPublicarCanal({ canal, p, margemMinima, fixos }: { canal: CanalMotor; p: ProdutoParaPublicar; margemMinima: number; fixos: Fixos }) {
  const info = CANAIS[canal];
  const [r, , publicando, formAct] = useFormAcao<Resultado>(publicarCanalAcao, null);
  const [titulo, setTitulo] = useState(p.nome.slice(0, 255));
  const [cats, setCats] = useState<CategoriaNorm[] | null>(null);
  const [cat, setCat] = useState<string | null>(null);
  const [catManual, setCatManual] = useState("");
  const [attrs, setAttrs] = useState<AtributoNorm[] | null>(null);
  const [carregando, setCarregando] = useState("");
  const [erro, setErro] = useState("");
  const [preco, setPreco] = useState(p.precoVenda ? p.precoVenda.toFixed(2) : "");
  const params = { ...fixos, custo: p.custo };
  const c = num(preco) > 0 ? custosCanal(num(preco), params) : null;
  const alvo = p.custo > 0 ? precoParaMargemCanal(margemMinima, params) : null;

  async function buscarCategorias(t: string) {
    setCarregando("categorias"); setErro("");
    const x = await categoriasCanalAcao(canal, t);
    setCarregando("");
    if (!x.ok) { setErro(x.mensagem); return; }
    setCats(x.lista);
    if (x.lista[0]) setCat(x.lista[0].id);
  }
  useEffect(() => { void buscarCategorias(p.nome); }, [p.nome]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!cat) { setAttrs(null); return; }
    let vivo = true;
    setCarregando("atributos");
    void atributosCanalAcao(canal, cat).then((x) => { if (!vivo) return; setCarregando(""); if (x.ok) setAttrs(x.lista); else { setAttrs([]); setErro(x.mensagem); } });
    return () => { vivo = false; };
  }, [cat, canal]);

  return (
    <form {...formAct}>
      <input type="hidden" name="canal" value={canal} />
      <input type="hidden" name="produtoId" value={p.id} />
      <input type="hidden" name="categoriaId" value={cat ?? ""} />
      <Bloco icone="etiqueta" titulo={<>Anúncio de <b>{p.codigo}</b></>}
        subtitulo={`${p.fotos} foto(s) · ${p.disponivel} disponível(is) · peso ${p.pesoKg ? `${p.pesoKg} kg` : "não cadastrado"} · ${p.medidas ? `${p.medidas.altura}×${p.medidas.largura}×${p.medidas.comprimento} cm` : "sem medidas"} · ${p.ncm ? `NCM ${p.ncm}` : "sem NCM"}`}>
        <div className="grid gap-3 md:grid-cols-4">
          <Campo rotulo={`Título (${titulo.length}/255)`} obrigatorio className="md:col-span-4">
            <input name="titulo" value={titulo} maxLength={255} onChange={(e) => setTitulo(e.target.value)} onBlur={() => titulo.trim() && titulo !== p.nome && void buscarCategorias(titulo)} className="campo" />
          </Campo>
          <div className="md:col-span-4">
            <span className="rotulo">Categoria</span>
            {carregando === "categorias" && <p className="text-[13px] text-slate-500">Buscando a categoria…</p>}
            {cats && !cats.length && <p className="text-[13px] text-amber-700">O marketplace não sugeriu categoria para este título: tente um título mais descritivo ou informe o número da categoria.</p>}
            <div className="flex flex-col gap-1">
              {cats?.map((x) => (
                <label key={x.id} className="flex items-center gap-2 text-[13px]"><input type="radio" name="cat" checked={cat === x.id} onChange={() => setCat(x.id)} /> <b>{x.nome}</b> <span className="font-mono text-[11px] text-slate-500">{x.id}</span></label>
              ))}
            </div>
            <div className="mt-2 flex items-center gap-2 text-[13px]">
              <input value={catManual} onChange={(e) => setCatManual(e.target.value)} placeholder="Procurar outra categoria (nome ou nº)" className="campo h-8 w-64 text-[12px]" />
              <button type="button" className="btn-sec h-8 text-[12px]" disabled={!catManual.trim()} onClick={() => {
                const t = catManual.trim();
                // número/código da categoria (ou tipo de produto da Amazon, em maiúsculas): usa direto; texto: procura pelo nome
                if (/^\d+$/.test(t) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t) || /^[A-Z][A-Z0-9_]{2,}$/.test(t)) setCat(t); else void buscarCategorias(t);
              }}>Usar</button>
            </div>
          </div>
        </div>
      </Bloco>

      <Bloco icone="ajustes" titulo={<>Dados que a <b>categoria</b> pede</>} subtitulo="SKU (código do produto), peso, medidas, código de barras e as fotos vão sozinhos. Os marcados com * são obrigatórios.">
        {carregando === "atributos" && <p className="text-[13px] text-slate-500">Carregando os campos da categoria…</p>}
        {attrs && !attrs.length && <p className="text-[13px] text-slate-500">Nada além do que o cadastro já tem.</p>}
        <div className="grid gap-3 md:grid-cols-3">
          {(attrs ?? []).slice(0, 30).map((a) => (
            <Campo key={`${cat}-${a.id}`} rotulo={a.nome} obrigatorio={a.obrigatorio}>
              {a.valores.length ? (
                <select name={`attr_${a.id}`} defaultValue="" className="campo"><option value="">—</option>{a.valores.map((v) => <option key={v.id} value={v.id}>{v.nome}</option>)}</select>
              ) : <input name={`attr_${a.id}`} className="campo" />}
            </Campo>
          ))}
        </div>
      </Bloco>

      <Bloco icone="valor" titulo={<>Preço, estoque e <b>descrição</b></>}>
        <div className="grid gap-3 md:grid-cols-4">
          <Campo rotulo="Preço (R$)" obrigatorio><input name="preco" value={preco} onChange={(e) => setPreco(e.target.value)} inputMode="decimal" className="campo" /></Campo>
          <Campo rotulo="Quantidade"><input name="quantidade" defaultValue={p.disponivel} inputMode="numeric" className="campo" /></Campo>
          <div className="flex flex-wrap items-center gap-3 self-end pb-2 text-[13px] md:col-span-2">
            {!p.custo && <span className="text-amber-700">Produto sem custo cadastrado: a margem não é real.</span>}
            {c && <span className={`font-semibold ${corMargem(c.margemPct, margemMinima)}`}>Margem {c.margemPct.toFixed(1)}% · lucro {brl(c.lucro)} · tarifa {brl(c.tarifa)}</span>}
            {alvo && c && c.margemPct < margemMinima && <button type="button" className="text-marca underline" onClick={() => setPreco(alvo.preco.toFixed(2))}>usar {brl(alvo.preco)} ({margemMinima}% de margem)</button>}
          </div>
          <Campo rotulo="Descrição (texto simples)" className="md:col-span-4"><textarea name="descricao" defaultValue={p.descricao || p.nome} rows={6} className="campo" /></Campo>
        </div>
        {publicando && <div className="mt-3"><BarraCarregando titulo={`Publicando ${noCanal(info)}`} segundos={15} etapas={[{ ate: 45, texto: "Enviando as fotos…" }, { ate: 90, texto: "Criando o anúncio…" }, { ate: 100, texto: "Ligando ao produto…" }]} /></div>}
        {erro && <p className="mt-2 text-[13px] text-red-700">{erro}</p>}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button className="btn-verde" disabled={publicando || !cat || !p.fotos || !p.pesoKg}>{publicando ? "Publicando…" : `Publicar ${noCanal(info)}`}</button>
          {!p.fotos && <span className="text-[13px] text-red-700">Cadastre ao menos uma foto no produto.</span>}
          {!p.pesoKg && <span className="text-[13px] text-red-700">Cadastre o peso do produto.</span>}
          {r && <span className={`text-[13px] ${r.ok ? "text-emerald-700" : "text-red-700"}`}>{r.mensagem}</span>}
          {r?.ok && <Link href={`/marketplaces/${info.slug}/anuncios`} className="text-[13px] text-marca underline">Ver anúncios</Link>}
        </div>
      </Bloco>
    </form>
  );
}
