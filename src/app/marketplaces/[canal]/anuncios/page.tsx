import Link from "@/components/Link";
import type { Prisma } from "@prisma/client";
import { exigirArea } from "@/lib/auth/atual";
import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import {
  alterarPrecoCanalAcao, analisarUmAnuncioCanalAcao, aplicarSugestaoCanalAcao, anunciosParaAnalisarCanalAcao, enviarEstoqueCanalAcao, importarAnunciosCanalAcao,
  pausarAnuncioCanalAcao, vincularAnuncioCanalAcao,
} from "@/lib/marketplaces/motor/acoes";
import { lojaDoCanal } from "@/lib/marketplaces/motor/loja";
import { fixosDoCanal } from "@/lib/marketplaces/motor/motor";
import { canalPorSlug, custosCanal, doCanal, noCanal } from "@/lib/marketplaces/motor/canais";
import { corMargem } from "@/lib/marketplaces/custosCalc";
import { NAO_ENCERRADO, DESEMPENHOS, STATUS_ANUNCIO, desempenho, type Desempenho } from "@/lib/marketplaces/tipos";
import { cadaPalavra, contem } from "@/lib/busca/palavras";
import { brl, dataHora } from "@/lib/ui/format";
import { Pagina, Pilula, RodapeLista } from "@/components/ui/Pagina";
import Resumo, { type Cartao } from "@/components/ui/Resumo";
import Icone from "@/components/Icone";
import BotaoForm from "@/components/marketplaces/BotaoForm";
import BotaoUmPorVez from "@/components/ui/BotaoUmPorVez";
import OutraEmpresaML from "@/components/marketplaces/OutraEmpresaML";
import Suspenso from "@/components/ui/Suspenso";
import FormSelecao from "@/components/ui/FormSelecao";

export const dynamic = "force-dynamic";
export async function generateMetadata({ params }: { params: Promise<{ canal: string }> }) {
  const c = canalPorSlug((await params).canal);
  return { title: c ? `Anúncios ${doCanal(c)}` : "Anúncios" };
}

const FILTROS: Desempenho[] = ["GANHANDO", "PERDENDO", "SEM_VENDAS", "PREJUIZO", "ESTAVEL", "PAUSADO"];

function Mini({ pontos }: { pontos: number[] }) {
  if (pontos.length < 2 || !pontos.some((p) => p > 0)) return null;
  const max = Math.max(...pontos), w = 64, h = 18;
  const d = pontos.map((p, i) => `${i ? "L" : "M"}${((i / (pontos.length - 1)) * w).toFixed(1)},${(h - (p / max) * (h - 2) - 1).toFixed(1)}`).join(" ");
  return <svg width={w} height={h} className="mt-0.5 text-slate-700" aria-hidden><path d={d} fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>;
}

export default async function AnunciosCanal({ params, searchParams }: { params: Promise<{ canal: string }>; searchParams: Promise<{ f?: string; d?: string; q?: string; pp?: string }> }) {
  const info = canalPorSlug((await params).canal);
  if (!info) notFound();
  const CANAL = info.canal, RAIZ = `/marketplaces/${info.slug}`, BASE = `${RAIZ}/anuncios`;
  await exigirArea(BASE);
  const sp = await searchParams;
  const { r, liberado, empresaCanal } = await lojaDoCanal(CANAL);
  const titulo = `Anúncios ${doCanal(info)}`;
  const trilha = [{ rotulo: "Vendas", href: "/vendas" }, { rotulo: "Marketplaces", href: "/marketplaces" }, { rotulo: info.nome, href: RAIZ }, { rotulo: "Anúncios" }];
  if (!liberado) return <Pagina titulo={titulo} icone="etiqueta" trilha={trilha}><OutraEmpresaML empresa={empresaCanal} marketplace={info.nome} artigo={info.artigo} /></Pagina>;

  const sem = sp.f === "sem", precos = sp.f === "precos";
  const filtro = FILTROS.includes(sp.d as Desempenho) ? (sp.d as Desempenho) : null;
  const pp = Math.min(1000, Math.max(50, Number(sp.pp) || 100));
  const where: Prisma.AnuncioMarketplaceWhereInput = {
    canal: CANAL,
    ...(sem ? { produtoId: null } : {}), ...(precos ? { precoSugerido: { not: null } } : {}), ...NAO_ENCERRADO,
    ...(filtro ? { desempenho: filtro } : {}),
    AND: cadaPalavra(sp.q, (p) => [{ titulo: contem(p) }, { sku: contem(p) }, { anuncioId: contem(p) }, { produto: { nome: contem(p) } }, { produto: { codigo: contem(p) } }]),
  };
  const desde = new Date(Date.now() - 30 * 86400_000);
  const [anuncios, total, grupos, semVinculo, nSugestoes, fixos] = await Promise.all([
    prisma.anuncioMarketplace.findMany({
      where, take: pp,
      orderBy: sem ? [{ titulo: "asc" }] : [{ vendas30: { sort: "desc", nulls: "last" } }, { visitas30: { sort: "desc", nulls: "last" } }, { titulo: "asc" }],
      include: { produto: { select: { id: true, codigo: true, nome: true, custo: true } }, metricas: { where: { dia: { gte: desde } }, orderBy: { dia: "asc" }, select: { dia: true, visitas: true } } },
    }),
    prisma.anuncioMarketplace.count({ where }),
    prisma.anuncioMarketplace.groupBy({ by: ["desempenho"], where: { canal: CANAL, ...NAO_ENCERRADO }, _count: true }),
    prisma.anuncioMarketplace.count({ where: { canal: CANAL, produtoId: null, ...NAO_ENCERRADO } }),
    prisma.anuncioMarketplace.count({ where: { canal: CANAL, precoSugerido: { not: null }, ...NAO_ENCERRADO } }),
    fixosDoCanal(CANAL, r),
  ]);
  const qtd = (d: Desempenho) => grupos.find((g) => g.desempenho === d)?._count ?? 0;
  const todos = grupos.reduce((s, g) => s + g._count, 0) || 1;
  const href = (d: Desempenho) => `${BASE}?${new URLSearchParams({ ...(filtro === d ? {} : { d }), ...(sp.q ? { q: sp.q } : {}) })}`;
  const cartoes: Cartao[] = [
    { rotulo: "Ganhando", valor: String(qtd("GANHANDO")), legenda: "vendas ou visitas subindo", icone: "subindo", cor: "verde", pct: (qtd("GANHANDO") / todos) * 100, href: href("GANHANDO"), ativo: filtro === "GANHANDO" },
    { rotulo: "Perdendo", valor: String(qtd("PERDENDO")), legenda: "vendas ou visitas caindo", icone: "caindo", cor: "vermelho", pct: (qtd("PERDENDO") / todos) * 100, href: href("PERDENDO"), ativo: filtro === "PERDENDO" },
    { rotulo: "Sem vendas em 30 dias", valor: String(qtd("SEM_VENDAS")), legenda: "veja visitas, preço e fotos", icone: "alerta", cor: "amarelo", pct: (qtd("SEM_VENDAS") / todos) * 100, href: href("SEM_VENDAS"), ativo: filtro === "SEM_VENDAS" },
    { rotulo: "Com prejuízo", valor: String(qtd("PREJUIZO")), legenda: "comissão + imposto + custo passam do preço", icone: "atrasado", cor: "vermelho", pct: (qtd("PREJUIZO") / todos) * 100, href: href("PREJUIZO"), ativo: filtro === "PREJUIZO" },
    { rotulo: "Estáveis / pausados", valor: `${qtd("ESTAVEL")} / ${qtd("PAUSADO")}`, legenda: "sem mudança · fora do ar", icone: "grafico", cor: "cinza", href: href("ESTAVEL"), ativo: filtro === "ESTAVEL" },
  ];
  const margemMin = Number(r?.margemMinimaPct ?? 10);
  const aba = (f: string, rot: string) => (
    <Link href={`${BASE}?${new URLSearchParams({ ...(f ? { f } : {}), ...(sp.q ? { q: sp.q } : {}) })}`} className={`aba ${(sem ? "sem" : precos ? "precos" : "") === f ? "aba-ativa" : ""}`}>{rot}</Link>
  );

  return (
    <Pagina titulo={titulo} icone="etiqueta" trilha={trilha}
      acoes={<div className="flex flex-wrap gap-2">
        {info.recursos.publicar && <Link href={`${RAIZ}/publicar`} className="btn h-8 text-[12px]"><Icone nome="mais" size={14} /> Publicar produtos</Link>}
        <Link href={`${RAIZ}/custos`} className="btn-sec h-8 text-[12px]"><Icone nome="caixa" size={14} /> Calculadora de preço</Link>
        <BotaoForm acao={importarAnunciosCanalAcao} campos={{ canal: CANAL }} rotulo={`Trazer anúncios ${doCanal(info)}`} secundario />
        <BotaoForm acao={enviarEstoqueCanalAcao} campos={{ canal: CANAL }} rotulo="Enviar estoque agora" secundario />
      </div>}>
      {!r?.refreshTokenCifrado && <p className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">{info.nome} ainda não está conectado. Configure em <Link href={RAIZ} className="underline">Marketplaces › {info.nome}</Link>.</p>}
      <Resumo cartoes={cartoes} />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <nav className="flex gap-1">{aba("", "Desempenho")}{aba("precos", `Sugestões de preço (${nSugestoes})`)}{aba("sem", `Sem produto (${semVinculo})`)}</nav>
        <form className="flex items-center gap-2">
          {(sem || precos) && <input type="hidden" name="f" value={sem ? "sem" : "precos"} />}{filtro && <input type="hidden" name="d" value={filtro} />}
          <input name="q" defaultValue={sp.q} placeholder="Título, SKU, anúncio ou produto" className="campo h-8 w-64 text-[13px]" />
          <button className="btn-sec h-8 text-[12px]">Buscar</button>
        </form>
        {r?.refreshTokenCifrado && (
          <div className="ml-auto flex items-start gap-3 text-[12px] text-slate-500">
            <span className="pt-2">Última análise: {r.ultimaAnaliseEm ? dataHora(r.ultimaAnaliseEm) : "nunca"}</span>
            <BotaoUmPorVez listar={anunciosParaAnalisarCanalAcao.bind(null, CANAL)} cada={analisarUmAnuncioCanalAcao} rotulo="Analisar agora" titulo="Analisando os anúncios" unidade="anúncios"
              resumo="{ok} anúncio(s) analisado(s)." vazio={`Nenhum anúncio no ar: clique em Trazer anúncios ${doCanal(info)}.`} secundario pararComErros={5} />
          </div>
        )}
      </div>
      {sem && <p className="mb-3 max-w-4xl text-[13px] text-slate-600">Anúncios sem produto do MXERP: as vendas deles não viram venda e o estoque não é enviado. Quando o SKU do anúncio (ou da variação) é igual ao código ou código de barras de um produto, ele é ligado sozinho; para os outros, informe o código.</p>}
      {precos ? (
        <>
          <p className="mb-3 max-w-4xl text-[13px] text-slate-600">Anúncios com margem abaixo da mínima de <b>{margemMin}%</b> e o preço que fecha a margem (comissão, taxa fixa, imposto, embalagem e custo já na conta). Nada muda sozinho: marque os que você aprova e confirme.</p>
          <FormSelecao cada={aplicarSugestaoCanalAcao} titulo="Aplicar as sugestões de preço" botao="Aplicar nos marcados" unidade="anúncios" resumo={`{ok} preço(s) alterado(s) ${noCanal(info)}.`} voltar={BASE}
            confirmar={`Mudar o preço dos anúncios marcados ${noCanal(info)} para o valor sugerido? A mudança vale na hora.`}>
            <div className="cartao overflow-x-auto">
              <table className="tabela">
                <thead><tr><th className="w-8"></th><th>Anúncio</th><th>Produto</th><th className="text-right">Preço hoje</th><th className="text-right">Sugerido</th><th className="text-right">Diferença</th><th className="text-right">Margem depois</th><th className="text-right" title="Últimos 30 dias">Vendas</th></tr></thead>
                <tbody>
                  {anuncios.map((a) => {
                    const preco = Number(a.preco ?? 0), novo = Number(a.precoSugerido ?? 0);
                    return (
                      <tr key={a.id}>
                        <td><input type="checkbox" name="ids" value={a.id} /></td>
                        <td className="min-w-72"><div className="line-clamp-2">{a.titulo}</div><div className="text-[11px] text-slate-500">{a.sugestaoMotivo}</div></td>
                        <td className="min-w-48">{a.produto ? <Link className="text-marca hover:underline" href={`/produtos/${a.produto.id}`}>{a.produto.codigo} · {a.produto.nome}</Link> : "—"}</td>
                        <td className="text-right">{brl(preco)}</td>
                        <td className="text-right font-semibold">{brl(novo)}</td>
                        <td className="text-right text-emerald-700">+{brl(novo - preco)}<div className="text-[11px]">{preco ? `${(((novo - preco) / preco) * 100).toFixed(1)}%` : ""}</div></td>
                        <td className={`text-right font-semibold ${a.margemSugerida != null ? corMargem(Number(a.margemSugerida), margemMin) : ""}`}>{a.margemSugerida != null ? `${Number(a.margemSugerida).toFixed(1)}%` : "—"}</td>
                        <td className="text-right">{a.vendas30 ?? "—"}</td>
                      </tr>
                    );
                  })}
                  {!anuncios.length && <tr><td colSpan={8} className="py-8 text-center text-slate-500">Nenhuma sugestão agora. Elas aparecem depois da análise, para anúncio com margem abaixo da mínima.</td></tr>}
                </tbody>
              </table>
              <RodapeLista total={total} mostrando={anuncios.length} mais={`${BASE}?${new URLSearchParams({ f: "precos", ...(sp.q ? { q: sp.q } : {}), pp: String(pp * 2) })}`} />
            </div>
          </FormSelecao>
        </>
      ) : (
      <div className="cartao overflow-x-auto">
        <table className="tabela">
          <thead><tr>
            <th>Anúncio</th><th>Produto</th><th className="text-right">Preço</th><th className="text-right" title="No marketplace / enviado pelo MXERP">Estoque</th>
            {!sem && <>{info.recursos.visitas && <th className="text-right" title="Últimos 30 dias">Visitas</th>}<th className="text-right" title="Unidades vendidas nos últimos 30 dias">Vendas</th>{info.recursos.visitas && <th className="text-right" title="Vendas ÷ visitas, 30 dias">Conversão</th>}<th className="text-right" title="Lucro ÷ preço, depois de comissão, taxa fixa, imposto, embalagem e custo">Margem</th><th className="min-w-56">Desempenho</th></>}
            <th className="w-24 text-right">Ações</th>
          </tr></thead>
          <tbody>
            {anuncios.map((a) => {
              const preco = Number(a.preco ?? 0);
              const c = a.produto && preco > 0 ? custosCanal(preco, { ...fixos, custo: Number(a.produto.custo ?? 0) }) : null;
              const conv = a.visitas30 ? ((a.vendas30 ?? 0) / a.visitas30) * 100 : null;
              const d = desempenho(a.desempenho);
              return (
                <tr key={a.id}>
                  <td className="min-w-72">
                    <div className="flex gap-2">
                      {a.imagem ? <img src={a.imagem} alt="" className="h-10 w-10 rounded border object-contain" /> : <span className="h-10 w-10 rounded border bg-slate-50" />}
                      <div className="min-w-0">
                        <div className="line-clamp-2">{a.titulo}</div>
                        <div className="flex flex-wrap items-center gap-1 text-[11px] text-slate-500">
                          {a.permalink ? <a href={a.permalink} target="_blank" rel="noreferrer" className="font-mono text-marca hover:underline">{a.anuncioId}</a> : <span className="font-mono">{a.anuncioId}</span>}
                          {a.variacaoId && <span>· variação</span>}
                          {a.sku && <span>· SKU {a.sku}</span>}
                          {a.status && a.status !== "active" && <span className="rounded bg-slate-100 px-1">{STATUS_ANUNCIO[a.status] ?? a.status}</span>}
                          {a.publicadoPeloErp && <span className="rounded bg-sky-50 px-1 text-sky-700">publicado pelo MXERP</span>}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="min-w-48">
                    {a.produto && !sem ? <Link className="text-marca hover:underline" href={`/produtos/${a.produto.id}`}>{a.produto.codigo} · {a.produto.nome}</Link> : (
                      <BotaoForm acao={vincularAnuncioCanalAcao} campos={{ id: a.id }} rotulo={a.produto ? "Trocar" : "Ligar"} secundario={!!a.produto}>
                        <input name="codigo" defaultValue={a.produto?.codigo ?? a.sku ?? ""} placeholder="Código do produto" className="campo h-8 w-32 font-mono text-[12px]" />
                      </BotaoForm>
                    )}
                    {!a.produto && !sem && <Pilula rotulo="Sem produto" cor="border-amber-300 bg-amber-50 text-amber-800" />}
                  </td>
                  <td className="text-right">{preco ? brl(preco) : "—"}</td>
                  <td className="text-right">{a.estoqueCanal ?? "—"}{a.estoqueEnviado != null && <div className="text-[11px] text-slate-500">enviado {a.estoqueEnviado}</div>}</td>
                  {!sem && <>
                    {info.recursos.visitas && <td className="text-right">{a.visitas30 ?? "—"}<Mini pontos={a.metricas.map((m) => m.visitas)} /></td>}
                    <td className="text-right">{a.vendas30 ?? "—"}{a.vendidosTotal != null && <div className="text-[11px] text-slate-500">{a.vendidosTotal} no total</div>}</td>
                    {info.recursos.visitas && <td className="text-right">{conv != null ? `${conv.toFixed(1)}%` : "—"}</td>}
                    <td className={`text-right font-semibold ${c ? corMargem(c.margemPct, margemMin) : ""}`}>{c ? <>{c.margemPct.toFixed(1)}%<div className="text-[11px] font-normal">{brl(c.lucro)}/un.</div><div className="text-[11px] font-normal text-slate-500">tarifa {brl(c.tarifa)}</div></> : <span className="font-normal text-slate-400">{a.produto ? "sem preço" : "—"}</span>}</td>
                    <td>
                      {d ? <span className={`pilula inline-flex items-center gap-1 ${d.pilula}`}><Icone nome={d.icone} size={12} />{d.rotulo}</span> : <span className="text-[12px] text-slate-400">não analisado</span>}
                      {a.motivo && <div className="mt-1 max-w-80 text-[11px] text-slate-600">{a.motivo}</div>}
                      {a.sugestaoMotivo && a.precoSugerido != null && <div className="mt-1 max-w-80 text-[11px] text-sky-800">{a.sugestaoMotivo} <Link href={`${BASE}?f=precos`} className="underline">Ver sugestões</Link></div>}
                      {a.erro && <div className="mt-1 max-w-80 text-[11px] text-red-700">{a.erro}</div>}
                    </td>
                  </>}
                  <td className="text-right">
                    <Suspenso direita classe="btn-sec h-8 text-[12px]" botao={<><Icone nome="opcoes" size={14} /></>}>
                      <div className="w-72 space-y-2 p-3 text-left text-[13px]">
                        <Link href={`${RAIZ}/custos?anuncio=${a.id}`} className="flex items-center gap-2 hover:underline"><Icone nome="caixa" size={14} /> Calcular custos e preço</Link>
                        {info.recursos.promocoes && <Link href={`${RAIZ}/promocoes?anuncio=${a.id}`} className="flex items-center gap-2 hover:underline"><Icone nome="percentual" size={14} /> Criar promoção</Link>}
                        {a.permalink && <a href={a.permalink} target="_blank" rel="noreferrer" className="flex items-center gap-2 hover:underline"><Icone nome="olho" size={14} /> Abrir {noCanal(info)}</a>}
                        <BotaoForm acao={alterarPrecoCanalAcao} campos={{ id: a.id }} rotulo="Mudar preço" secundario confirmar={`Mudar o preço deste anúncio ${noCanal(info)}? A mudança vale na hora.`}>
                          <input name="preco" defaultValue={preco ? preco.toFixed(2) : ""} inputMode="decimal" className="campo h-8 w-24 text-[12px]" />
                        </BotaoForm>
                        {a.status === "active" && <BotaoForm acao={pausarAnuncioCanalAcao} campos={{ id: a.id, status: "paused" }} rotulo="Pausar anúncio" secundario confirmar={`Tirar este anúncio do ar ${noCanal(info)}?`} />}
                        {a.status === "paused" && <BotaoForm acao={pausarAnuncioCanalAcao} campos={{ id: a.id, status: "active" }} rotulo="Reativar anúncio" secundario />}
                      </div>
                    </Suspenso>
                  </td>
                </tr>
              );
            })}
            {!anuncios.length && <tr><td colSpan={10} className="py-8 text-center text-slate-500">{sem ? "Todos os anúncios estão ligados a um produto." : filtro ? `Nenhum anúncio "${DESEMPENHOS[filtro].rotulo}".` : `Nenhum anúncio ainda: clique em Trazer anúncios ${doCanal(info)} ou publique os seus produtos.`}</td></tr>}
          </tbody>
        </table>
        <RodapeLista total={total} mostrando={anuncios.length} mais={`${BASE}?${new URLSearchParams({ ...(sem ? { f: "sem" } : {}), ...(filtro ? { d: filtro } : {}), ...(sp.q ? { q: sp.q } : {}), pp: String(pp * 2) })}`} />
      </div>
      )}
    </Pagina>
  );
}
