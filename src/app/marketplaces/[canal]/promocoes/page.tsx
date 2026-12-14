import { notFound } from "next/navigation";
import Link from "@/components/Link";
import type { Prisma } from "@prisma/client";
import { exigirArea } from "@/lib/auth/atual";
import { prisma } from "@/lib/db";
import { atualizarPromocoesCanalAcao, sairPromocaoCanalAcao } from "@/lib/marketplaces/motor/acoes";
import { corMargem } from "@/lib/marketplaces/custosCalc";
import { lojaDoCanal } from "@/lib/marketplaces/motor/loja";
import { canalPorSlug, doCanal, noCanal, oCanal } from "@/lib/marketplaces/motor/canais";
import { NAO_ENCERRADO } from "@/lib/marketplaces/tipos";
import { brl, data } from "@/lib/ui/format";
import { Pagina, Pilula } from "@/components/ui/Pagina";
import Resumo, { type Cartao } from "@/components/ui/Resumo";
import BotaoForm from "@/components/marketplaces/BotaoForm";
import CriarPromocaoCanal from "@/components/marketplaces/CriarPromocaoCanal";
import OutraEmpresaML from "@/components/marketplaces/OutraEmpresaML";

export const dynamic = "force-dynamic";
export const metadata = { title: "Promoções do marketplace" };

/** Promoções de um marketplace do motor: cria com simulação da margem e confirmação, mostra a margem no preço promocional e tira o produto. */
export default async function PromocoesCanal({ params, searchParams }: { params: Promise<{ canal: string }>; searchParams: Promise<{ s?: string; anuncio?: string }> }) {
  const info = canalPorSlug((await params).canal);
  if (!info) notFound();
  const CANAL = info.canal;
  const RAIZ = `/marketplaces/${info.slug}`;
  const BASE = `${RAIZ}/promocoes`;
  await exigirArea(BASE);
  const sp = await searchParams;
  const { r, liberado, empresaCanal } = await lojaDoCanal(info.canal);
  const titulo = `Promoções ${doCanal(info)}`;
  const trilha = [{ rotulo: "Vendas", href: "/vendas" }, { rotulo: "Marketplaces", href: "/marketplaces" }, { rotulo: info.nome, href: RAIZ }, { rotulo: "Promoções" }];
  if (!liberado) return <Pagina titulo={titulo} icone="percentual" trilha={trilha}><OutraEmpresaML empresa={empresaCanal} marketplace={info.nome} artigo={info.artigo} /></Pagina>;

  const margemMin = Number(r?.margemMinimaPct ?? 10);
  const filtro = ["ar", "agendadas", "ruins"].includes(sp.s ?? "") ? sp.s! : "";
  const base: Prisma.PromocaoMarketplaceWhereInput = { canal: CANAL, visto: true };
  const where: Prisma.PromocaoMarketplaceWhereInput =
    filtro === "ar" ? { ...base, status: "started" }
      : filtro === "agendadas" ? { ...base, status: "pending" }
        : filtro === "ruins" ? { ...base, margemPct: { lt: margemMin } } : base;
  const [promos, nAr, nAgendadas, nRuins, nTotal, ativos] = await Promise.all([
    prisma.promocaoMarketplace.findMany({ where, orderBy: [{ status: "desc" }, { fim: { sort: "asc", nulls: "last" } }], take: 500 }),
    prisma.promocaoMarketplace.count({ where: { ...base, status: "started" } }),
    prisma.promocaoMarketplace.count({ where: { ...base, status: "pending" } }),
    prisma.promocaoMarketplace.count({ where: { ...base, margemPct: { lt: margemMin } } }),
    prisma.promocaoMarketplace.count({ where: base }),
    prisma.anuncioMarketplace.findMany({
      where: { canal: CANAL, status: "active", preco: { gt: 0 } },
      orderBy: [{ titulo: "asc" }, { variacaoId: "asc" }],
      select: { id: true, anuncioId: true, titulo: true, preco: true, sku: true, produtoId: true },
    }),
  ]);
  const anuncios = await prisma.anuncioMarketplace.findMany({
    where: { canal: CANAL, anuncioId: { in: [...new Set(promos.map((p) => p.anuncioId))] }, ...NAO_ENCERRADO },
    orderBy: { variacaoId: "asc" },
    select: { anuncioId: true, titulo: true, permalink: true, vendas30: true, produto: { select: { id: true, codigo: true } } },
  });
  const anuncio = new Map<string, (typeof anuncios)[number]>();
  for (const a of anuncios) if (!anuncio.has(a.anuncioId)) anuncio.set(a.anuncioId, a);
  // um item por anúncio (as variações entram juntas no desconto); só os ligados a produto têm conta de margem
  const opcoes = new Map<string, { id: string; titulo: string; preco: number; sku: string | null }>();
  for (const a of ativos) if (a.produtoId && !opcoes.has(a.anuncioId)) opcoes.set(a.anuncioId, { id: a.id, titulo: a.titulo, preco: Number(a.preco), sku: a.sku });
  const semProduto = new Set(ativos.filter((a) => !a.produtoId).map((a) => a.anuncioId)).size;

  const href = (s: string) => `${BASE}${filtro === s ? "" : `?s=${s}`}`;
  const cartoes: Cartao[] = [
    { rotulo: "No ar", valor: String(nAr), legenda: "anúncios com desconto valendo agora", icone: "confirmado", cor: "verde", pct: nTotal ? (nAr / nTotal) * 100 : 0, href: href("ar"), ativo: filtro === "ar" },
    { rotulo: "Agendadas", valor: String(nAgendadas), legenda: "começam mais tarde", icone: "calendario", cor: "azul", pct: nTotal ? (nAgendadas / nTotal) * 100 : 0, href: href("agendadas"), ativo: filtro === "agendadas" },
    { rotulo: "Abaixo da margem mínima", valor: String(nRuins), legenda: `margem no preço promocional menor que ${margemMin}%`, icone: "atrasado", cor: "vermelho", pct: nTotal ? (nRuins / nTotal) * 100 : 0, href: href("ruins"), ativo: filtro === "ruins" },
  ];

  return (
    <Pagina titulo={titulo} icone="percentual" trilha={trilha}
      acoes={<div className="flex flex-wrap gap-2">
        {info.recursos.promocoes && <BotaoForm acao={atualizarPromocoesCanalAcao} campos={{ canal: info.canal }} rotulo="Atualizar promoções" secundario />}
        <Link href={`${RAIZ}/anuncios`} className="btn-sec h-8 text-[12px]">Anúncios</Link>
      </div>}>
      <Resumo cartoes={cartoes} />
      <p className="mb-3 max-w-4xl text-[13px] text-slate-600">
        Crie uma promoção de preço fixo para um anúncio. Antes de criar, o MXERP mostra a margem <b>no preço promocional</b>, com comissão {doCanal(info)}, taxa fixa, imposto, embalagem e custo do produto,
        e só cria depois que você confirma. Todas as variações do anúncio entram no mesmo preço.
        {semProduto > 0 && <> {semProduto} anúncio(s) ativo(s) sem produto ligado não aparecem na lista: ligue em <Link href={`${RAIZ}/anuncios`} className="text-marca hover:underline">Anúncios</Link>.</>}
      </p>
      {info.recursos.promocoes ? <CriarPromocaoCanal anuncios={[...opcoes.values()]} inicial={sp.anuncio} nome={noCanal(info)} /> : <p className="mb-3 text-[13px] text-amber-800">{oCanal(info)} não deixa criar promoção pela API: crie na Central do Vendedor.</p>}
      <div className="cartao overflow-x-auto">
        <table className="tabela">
          <thead><tr>
            <th>Anúncio</th><th>Promoção</th><th>Período</th><th className="text-right">Preço normal</th><th className="text-right">Preço na promoção</th>
            <th className="text-right">Margem na promoção</th><th>Situação</th><th>Decisão</th>
          </tr></thead>
          <tbody>
            {promos.map((p) => {
              const a = anuncio.get(p.anuncioId);
              const noAr = p.status === "started";
              const margem = p.margemPct != null ? Number(p.margemPct) : null;
              const original = Number(p.precoOriginal ?? 0), promo = Number(p.precoPromo ?? 0);
              return (
                <tr key={p.id}>
                  <td className="min-w-64">
                    <div className="line-clamp-2">{a?.titulo ?? p.anuncioId}</div>
                    <div className="text-[11px] text-slate-500">
                      {a?.permalink ? <a href={a.permalink} target="_blank" rel="noreferrer" className="font-mono text-marca hover:underline">{p.anuncioId}</a> : <span className="font-mono">{p.anuncioId}</span>}
                      {a?.produto && <> · <Link href={`/produtos/${a.produto.id}`} className="hover:underline">{a.produto.codigo}</Link></>}
                      {a?.vendas30 != null && <> · {a.vendas30} venda(s) em 30 dias</>}
                    </div>
                  </td>
                  <td>{p.nome ?? "Promoção"}<div className="font-mono text-[11px] text-slate-500">nº {p.promocaoId}</div></td>
                  <td className="whitespace-nowrap text-[12px]">{p.inicio ? data(p.inicio) : "—"} a {p.fim ? data(p.fim) : "—"}</td>
                  <td className="text-right">{original ? brl(original) : "—"}</td>
                  <td className="text-right font-semibold">{promo ? brl(promo) : "—"}{original > 0 && promo > 0 && <div className="text-[11px] font-normal text-red-700">-{(((original - promo) / original) * 100).toFixed(0)}%</div>}</td>
                  <td className={`text-right font-semibold ${margem != null ? corMargem(margem, margemMin) : ""}`}>{margem != null ? <>{margem.toFixed(1)}%<div className="text-[11px] font-normal">{brl(p.lucro ?? 0)}/un.</div></> : <span className="font-normal text-slate-400">sem produto</span>}</td>
                  <td>
                    {noAr ? <Pilula rotulo="No ar" cor="border-emerald-300 bg-emerald-50 text-emerald-700" /> : <Pilula rotulo="Agendada" cor="border-sky-300 bg-sky-50 text-sky-800" />}
                    {margem != null && margem < 0 && <div className="mt-1"><Pilula rotulo="Prejuízo" cor="border-red-300 bg-red-50 text-red-700" /></div>}
                    {p.erro && <div className="mt-1 max-w-64 text-[11px] text-red-700">{p.erro}</div>}
                  </td>
                  <td>
                    <BotaoForm acao={sairPromocaoCanalAcao} campos={{ id: p.id }} rotulo="Tirar da promoção" secundario
                      confirmar={`Tirar o anúncio "${a?.titulo ?? p.anuncioId}" desta promoção? ${noAr ? `O preço volta ao normal ${noCanal(info)}.` : "Ele não entra mais quando a promoção começar."}`} />
                  </td>
                </tr>
              );
            })}
            {!promos.length && <tr><td colSpan={8} className="py-8 text-center text-slate-500">{filtro ? "Nenhuma promoção neste filtro." : "Nenhuma promoção no ar ou agendada. Crie uma acima ou clique em Atualizar promoções para buscar as que foram criadas na Central do Vendedor."}</td></tr>}
          </tbody>
        </table>
      </div>
    </Pagina>
  );
}
