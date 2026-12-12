"use client";

import { useEffect, useState } from "react";
import { useFormAcao } from "@/components/ui/useFormAcao";
import { atributosAcao, categoriasAcao, publicarAcao, simularAcao, type Resultado } from "@/lib/marketplaces/acoes";
import type { AtributoCategoria, CategoriaSugerida } from "@/lib/marketplaces/publicarML";
import { corMargem } from "@/lib/marketplaces/custosCalc";
import { Bloco, Campo } from "@/components/ui/Pagina";
import { BarraCarregando } from "@/components/ui/BarraCarregando";
import Link from "@/components/Link";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const num = (s: string) => Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s) || 0;

type Produto = { id: string; codigo: string; nome: string; descricao: string; precoVenda: number; custo: number; disponivel: number; fotos: number; marca: string; modelo: string; gtin: string | null };

/** Revisar e publicar um produto: categoria sugerida, atributos que a categoria exige, preço com a margem na hora. */
export default function FormPublicarML({ p, tipoPadrao, margemMinima }: { p: Produto; tipoPadrao: string; margemMinima: number }) {
  const [r, , publicando, formAct] = useFormAcao<Resultado>(publicarAcao, null);
  const [titulo, setTitulo] = useState(p.nome.slice(0, 60));
  const [cats, setCats] = useState<CategoriaSugerida[] | null>(null);
  const [cat, setCat] = useState("");
  const [attrs, setAttrs] = useState<AtributoCategoria[] | null>(null);
  const [carregando, setCarregando] = useState("");
  const [erro, setErro] = useState("");
  const [tipo, setTipo] = useState(tipoPadrao);
  const [preco, setPreco] = useState(p.precoVenda ? p.precoVenda.toFixed(2) : "");
  const [margem, setMargem] = useState<{ pct: number; lucro: number; sugerido?: number } | null>(null);

  async function buscarCategorias(t: string) {
    setCarregando("categorias"); setErro("");
    const x = await categoriasAcao(t);
    setCarregando("");
    if (!x.ok) { setErro(x.mensagem); return; }
    setCats(x.lista);
    if (x.lista[0]) setCat(x.lista[0].id);
  }
  useEffect(() => { void buscarCategorias(p.nome); }, [p.nome]);
  useEffect(() => {
    if (!cat) { setAttrs(null); return; }
    let vivo = true;
    setCarregando("atributos");
    void atributosAcao(cat).then((x) => { if (!vivo) return; setCarregando(""); if (x.ok) setAttrs(x.lista); else setErro(x.mensagem); });
    return () => { vivo = false; };
  }, [cat]);

  async function calcular() {
    setCarregando("custos");
    const x = await simularAcao({ preco: num(preco), custo: p.custo, tipo, categoriaId: cat, produtoId: p.id, margemPct: margemMinima });
    setCarregando("");
    if (!x.ok) { setErro(x.mensagem); return; }
    setMargem({ pct: x.s.margemPct, lucro: x.s.lucro, sugerido: x.sugerido?.preco });
  }

  const inicial = (a: AtributoCategoria) => (a.id === "BRAND" ? p.marca : a.id === "MODEL" ? p.modelo : "");
  const visiveis = (attrs ?? []).filter((a) => !["SELLER_SKU", "GTIN", "EMPTY_GTIN_REASON", "ITEM_CONDITION"].includes(a.id));

  return (
    <form {...formAct}>
      <input type="hidden" name="produtoId" value={p.id} />
      <input type="hidden" name="categoriaId" value={cat} />
      <Bloco icone="etiqueta" titulo={<>Anúncio de <b>{p.codigo}</b></>} subtitulo={`${p.fotos} foto(s) do cadastro · ${p.disponivel} disponível(is) · ${p.gtin ? `código de barras ${p.gtin}` : "sem código de barras (vai como \"não tem código\")"}`}>
        <div className="grid gap-3 md:grid-cols-4">
          <Campo rotulo={`Título (${titulo.length}/60)`} obrigatorio className="md:col-span-3">
            <input name="titulo" value={titulo} maxLength={60} onChange={(e) => setTitulo(e.target.value)} onBlur={() => titulo.trim() && titulo !== p.nome && void buscarCategorias(titulo)} className="campo" />
          </Campo>
          <Campo rotulo="Tipo de anúncio"><select name="tipo" value={tipo} onChange={(e) => { setTipo(e.target.value); setMargem(null); }} className="campo"><option value="gold_special">Clássico</option><option value="gold_pro">Premium</option></select></Campo>
          <div className="md:col-span-4">
            <span className="rotulo">Categoria</span>
            {carregando === "categorias" && <p className="text-[13px] text-slate-500">Buscando a categoria no Mercado Livre…</p>}
            {cats && !cats.length && <p className="text-[13px] text-amber-700">O Mercado Livre não sugeriu categoria para este título: tente um título mais descritivo.</p>}
            <div className="flex flex-col gap-1">
              {cats?.map((c) => (
                <label key={c.id} className="flex items-center gap-2 text-[13px]"><input type="radio" name="cat" checked={cat === c.id} onChange={() => setCat(c.id)} /> {c.dominio} › <b>{c.nome}</b> <span className="font-mono text-[11px] text-slate-500">{c.id}</span></label>
              ))}
            </div>
          </div>
        </div>
      </Bloco>

      <Bloco icone="ajustes" titulo={<>Dados que a <b>categoria</b> pede</>} subtitulo="SKU (código do produto) e código de barras vão sozinhos. Os marcados com * são obrigatórios.">
        {carregando === "atributos" && <p className="text-[13px] text-slate-500">Carregando os campos da categoria…</p>}
        {attrs && !visiveis.length && <p className="text-[13px] text-slate-500">Nada além do que o cadastro já tem.</p>}
        <div className="grid gap-3 md:grid-cols-3">
          {visiveis.map((a) => (
            <Campo key={`${cat}-${a.id}`} rotulo={a.nome} obrigatorio={a.obrigatorio}>
              {a.valores.length ? (
                <select name={`attr_${a.id}`} defaultValue={a.valores.find((v) => v.nome.toLowerCase() === inicial(a).toLowerCase())?.id ?? ""} className="campo">
                  <option value="">—</option>{a.valores.map((v) => <option key={v.id} value={v.id}>{v.nome}</option>)}
                </select>
              ) : <input name={`attr_${a.id}`} defaultValue={inicial(a)} placeholder={a.unidades.length ? `ex.: 10 ${a.unidades[0]}` : a.dica} className="campo" />}
            </Campo>
          ))}
        </div>
      </Bloco>

      <Bloco icone="valor" titulo={<>Preço, estoque e <b>descrição</b></>}>
        <div className="grid gap-3 md:grid-cols-4">
          <Campo rotulo="Preço (R$)" obrigatorio><input name="preco" value={preco} onChange={(e) => { setPreco(e.target.value); setMargem(null); }} inputMode="decimal" className="campo" /></Campo>
          <Campo rotulo="Quantidade"><input name="quantidade" defaultValue={p.disponivel} inputMode="numeric" className="campo" /></Campo>
          <Campo rotulo="Condição"><select name="condicao" defaultValue="new" className="campo"><option value="new">Novo</option><option value="used">Usado</option></select></Campo>
          <Campo rotulo="Garantia do vendedor"><input name="garantia" defaultValue="90 dias" className="campo" /></Campo>
          <div className="flex flex-wrap items-center gap-3 text-[13px] md:col-span-4">
            <button type="button" className="btn-sec h-8 text-[12px]" onClick={calcular} disabled={!cat || !num(preco) || carregando === "custos"}>{carregando === "custos" ? "Calculando…" : "Calcular margem"}</button>
            {!p.custo && <span className="text-amber-700">Produto sem custo cadastrado: a margem não é real.</span>}
            {margem && <span className={`font-semibold ${corMargem(margem.pct, margemMinima)}`}>Margem {margem.pct.toFixed(1)}% · lucro {brl(margem.lucro)} por unidade</span>}
            {margem?.sugerido && margem.pct < margemMinima && <button type="button" className="text-marca underline" onClick={() => { setPreco(margem.sugerido!.toFixed(2)); setMargem(null); }}>usar {brl(margem.sugerido)} ({margemMinima}% de margem)</button>}
          </div>
          <Campo rotulo="Descrição (texto simples)" className="md:col-span-4"><textarea name="descricao" defaultValue={p.descricao || p.nome} rows={6} className="campo" /></Campo>
        </div>
        {carregando === "custos" && <div className="mt-3"><BarraCarregando titulo="Consultando o Mercado Livre" segundos={5} etapas={[{ ate: 50, texto: "Tarifa…" }, { ate: 100, texto: "Frete…" }]} /></div>}
        {publicando && <div className="mt-3"><BarraCarregando titulo="Publicando no Mercado Livre" segundos={15} etapas={[{ ate: 45, texto: "Enviando as fotos…" }, { ate: 85, texto: "Criando o anúncio…" }, { ate: 100, texto: "Descrição…" }]} /></div>}
        {erro && <p className="mt-2 text-[13px] text-red-700">{erro}</p>}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button className="btn-verde" disabled={publicando || !cat || !p.fotos}>{publicando ? "Publicando…" : "Publicar no Mercado Livre"}</button>
          {!p.fotos && <span className="text-[13px] text-red-700">Cadastre ao menos uma foto no produto.</span>}
          {r && <span className={`text-[13px] ${r.ok ? "text-emerald-700" : "text-red-700"}`}>{r.mensagem}</span>}
          {r?.ok && <Link href="/marketplaces/anuncios" className="text-[13px] text-marca underline">Ver anúncios</Link>}
        </div>
      </Bloco>
    </form>
  );
}
