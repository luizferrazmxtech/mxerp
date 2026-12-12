import Link from "@/components/Link";
import type { Prisma } from "@prisma/client";
import { exigirArea } from "@/lib/auth/atual";
import { prisma } from "@/lib/db";
import { atualizarExtrasAcao, participarPromocaoAcao } from "@/lib/marketplaces/acoes";
import { COM_PRECO, TIPOS_PROMOCAO } from "@/lib/marketplaces/extrasML";
import { corMargem } from "@/lib/marketplaces/custosCalc";
import { lojaDoML } from "@/lib/marketplaces/lojaML";
import { CANAL_ML, NAO_ENCERRADO } from "@/lib/marketplaces/tipos";
import { brl, data } from "@/lib/ui/format";
import { Pagina, Pilula } from "@/components/ui/Pagina";
import Resumo, { type Cartao } from "@/components/ui/Resumo";
import BotaoForm from "@/components/marketplaces/BotaoForm";
import EntrarPromocao from "@/components/marketplaces/EntrarPromocao";
import OutraEmpresaML from "@/components/marketplaces/OutraEmpresaML";

export const dynamic = "force-dynamic";
export const metadata = { title: "Promoções do Mercado Livre" };

/** Promoções do Mercado Livre em que os anúncios podem entrar, com a margem no preço promocional. Entrar ou sair só com confirmação. */
export default async function PromocoesML({ searchParams }: { searchParams: Promise<{ s?: string }> }) {
  await exigirArea("/marketplaces/promocoes");
  const sp = await searchParams;
  const { r, liberado, empresaML } = await lojaDoML();
  const trilha = [{ rotulo: "Vendas", href: "/vendas" }, { rotulo: "Marketplaces", href: "/marketplaces" }, { rotulo: "Promoções" }];
  if (!liberado) return <Pagina titulo="Promoções do Mercado Livre" icone="percentual" trilha={trilha}><OutraEmpresaML empresa={empresaML} /></Pagina>;

  const margemMin = Number(r?.margemMinimaPct ?? 10);
  const filtro = ["boas", "ruins", "dentro"].includes(sp.s ?? "") ? sp.s! : "";
  const base: Prisma.PromocaoMarketplaceWhereInput = { canal: CANAL_ML };
  const candidata: Prisma.PromocaoMarketplaceWhereInput = { ...base, status: { not: "started" } };
  const where: Prisma.PromocaoMarketplaceWhereInput =
    filtro === "boas" ? { ...candidata, margemPct: { gte: margemMin } }
      : filtro === "ruins" ? { ...candidata, margemPct: { lt: margemMin } }
        : filtro === "dentro" ? { ...base, status: "started" } : base;
  const [promos, nBoas, nRuins, nDentro, nTotal] = await Promise.all([
    prisma.promocaoMarketplace.findMany({ where, orderBy: [{ fim: { sort: "asc", nulls: "last" } }, { margemPct: { sort: "desc", nulls: "last" } }], take: 500 }),
    prisma.promocaoMarketplace.count({ where: { ...candidata, margemPct: { gte: margemMin } } }),
    prisma.promocaoMarketplace.count({ where: { ...candidata, margemPct: { lt: margemMin } } }),
    prisma.promocaoMarketplace.count({ where: { ...base, status: "started" } }),
    prisma.promocaoMarketplace.count({ where: base }),
  ]);
  const anuncios = await prisma.anuncioMarketplace.findMany({
    where: { canal: CANAL_ML, anuncioId: { in: [...new Set(promos.map((p) => p.anuncioId))] }, ...NAO_ENCERRADO },
    select: { anuncioId: true, titulo: true, permalink: true, preco: true, vendas30: true, produto: { select: { id: true, codigo: true } } },
  });
  const anuncio = new Map(anuncios.map((a) => [a.anuncioId, a]));
  const href = (s: string) => `/marketplaces/promocoes${filtro === s ? "" : `?s=${s}`}`;
  const cartoes: Cartao[] = [
    { rotulo: "Vale entrar", valor: String(nBoas), legenda: `margem no preço promocional de ${margemMin}% ou mais`, icone: "subindo", cor: "verde", pct: nTotal ? (nBoas / nTotal) * 100 : 0, href: href("boas"), ativo: filtro === "boas" },
    { rotulo: "Abaixo da margem mínima", valor: String(nRuins), legenda: "entrar derruba a margem ou dá prejuízo", icone: "atrasado", cor: "vermelho", pct: nTotal ? (nRuins / nTotal) * 100 : 0, href: href("ruins"), ativo: filtro === "ruins" },
    { rotulo: "Participando", valor: String(nDentro), legenda: "anúncios dentro de alguma promoção", icone: "confirmado", cor: "azul", pct: nTotal ? (nDentro / nTotal) * 100 : 0, href: href("dentro"), ativo: filtro === "dentro" },
  ];

  return (
    <Pagina titulo="Promoções do Mercado Livre" icone="percentual" trilha={trilha}
      acoes={<div className="flex flex-wrap gap-2">
        <BotaoForm acao={atualizarExtrasAcao} rotulo="Atualizar promoções" secundario />
        <Link href="/marketplaces/anuncios" className="btn-sec h-8 text-[12px]">Anúncios</Link>
      </div>}>
      <Resumo cartoes={cartoes} />
      <p className="mb-3 max-w-4xl text-[13px] text-slate-600">
        Cada linha é um convite do Mercado Livre para um anúncio. A margem é a simulação <b>no preço promocional</b>, com tarifa, frete, imposto, embalagem, Mercado Ads e custo do produto, já contando a parte do desconto que o Mercado Livre paga.
        Nada entra sozinho: o anúncio só participa depois que você confirma.
      </p>
      <div className="cartao overflow-x-auto">
        <table className="tabela">
          <thead><tr>
            <th>Anúncio</th><th>Promoção</th><th>Período</th><th className="text-right">Preço hoje</th><th className="text-right">Preço na promoção</th><th className="text-right" title="Parte do desconto paga pelo Mercado Livre">Ajuda do ML</th>
            <th className="text-right">Margem na promoção</th><th>Situação</th><th className="min-w-72">Decisão</th>
          </tr></thead>
          <tbody>
            {promos.map((p) => {
              const a = anuncio.get(p.anuncioId);
              const dentro = p.status === "started";
              const margem = p.margemPct != null ? Number(p.margemPct) : null;
              const original = Number(p.precoOriginal ?? a?.preco ?? 0), promo = Number(p.precoPromo ?? 0);
              const comPreco = COM_PRECO.has(p.tipo);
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
                  <td>{p.nome ?? TIPOS_PROMOCAO[p.tipo] ?? p.tipo}{p.nome && p.nome !== TIPOS_PROMOCAO[p.tipo] && <div className="text-[11px] text-slate-500">{TIPOS_PROMOCAO[p.tipo] ?? p.tipo}</div>}</td>
                  <td className="whitespace-nowrap text-[12px]">{p.inicio ? data(p.inicio) : "—"} a {p.fim ? data(p.fim) : "—"}</td>
                  <td className="text-right">{original ? brl(original) : "—"}</td>
                  <td className="text-right font-semibold">{promo ? brl(promo) : "—"}{original > 0 && promo > 0 && <div className="text-[11px] font-normal text-red-700">-{(((original - promo) / original) * 100).toFixed(0)}%</div>}
                    {comPreco && (p.precoMin != null || p.precoMax != null) && <div className="text-[11px] font-normal text-slate-500">{p.precoMin != null ? `de ${brl(p.precoMin)}` : ""} {p.precoMax != null ? `até ${brl(p.precoMax)}` : ""}</div>}</td>
                  <td className="text-right">{p.meliPct != null && Number(p.meliPct) > 0 ? `${Number(p.meliPct).toFixed(1)}%` : "—"}</td>
                  <td className={`text-right font-semibold ${margem != null ? corMargem(margem, margemMin) : ""}`}>{margem != null ? <>{margem.toFixed(1)}%<div className="text-[11px] font-normal">{brl(p.lucro ?? 0)}/un.</div></> : <span className="font-normal text-slate-400">sem produto</span>}</td>
                  <td>
                    {dentro ? <Pilula rotulo="Participando" cor="border-sky-300 bg-sky-50 text-sky-800" />
                      : margem == null ? <Pilula rotulo="Sem conta" cor="border-slate-300 bg-slate-50 text-slate-600" />
                        : margem >= margemMin ? <Pilula rotulo="Vale entrar" cor="border-emerald-300 bg-emerald-50 text-emerald-700" />
                          : margem >= 0 ? <Pilula rotulo="Margem baixa" cor="border-amber-300 bg-amber-50 text-amber-800" />
                            : <Pilula rotulo="Prejuízo" cor="border-red-300 bg-red-50 text-red-700" />}
                    {p.erro && <div className="mt-1 max-w-64 text-[11px] text-red-700">{p.erro}</div>}
                  </td>
                  <td>
                    {dentro ? (
                      <BotaoForm acao={participarPromocaoAcao} campos={{ id: p.id, entrar: "0" }} rotulo="Sair da promoção" secundario
                        confirmar={`Tirar o anúncio "${a?.titulo ?? p.anuncioId}" desta promoção? O preço volta ao normal no Mercado Livre.`} />
                    ) : (
                      <EntrarPromocao id={p.id} titulo={a?.titulo ?? p.anuncioId} preco={promo} comPreco={comPreco} margem={margem} lucro={p.lucro != null ? Number(p.lucro) : null} margemMin={margemMin} destaque={margem != null && margem >= margemMin} />
                    )}
                  </td>
                </tr>
              );
            })}
            {!promos.length && <tr><td colSpan={9} className="py-8 text-center text-slate-500">{filtro ? "Nenhuma promoção neste filtro." : "Nenhuma promoção disponível para os seus anúncios. Clique em Atualizar promoções para consultar o Mercado Livre."}</td></tr>}
          </tbody>
        </table>
      </div>
    </Pagina>
  );
}
