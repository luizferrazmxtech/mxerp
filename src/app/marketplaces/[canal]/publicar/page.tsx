import Link from "@/components/Link";
import type { Prisma } from "@prisma/client";
import { exigirArea } from "@/lib/auth/atual";
import { prisma } from "@/lib/db";
import { naLoja } from "@/lib/empresa/loja";
import { notFound } from "next/navigation";
import { publicarLoteCanalAcao } from "@/lib/marketplaces/motor/acoes";
import { lojaDoCanal } from "@/lib/marketplaces/motor/loja";
import { disponivel } from "@/lib/marketplaces/motor/anuncios";
import { canalPorSlug, noCanal } from "@/lib/marketplaces/motor/canais";
import { NAO_ENCERRADO } from "@/lib/marketplaces/tipos";
import { cadaPalavra, contem } from "@/lib/busca/palavras";
import { brl } from "@/lib/ui/format";
import { Pagina, RodapeLista } from "@/components/ui/Pagina";
import FormSelecao from "@/components/ui/FormSelecao";
import OutraEmpresaML from "@/components/marketplaces/OutraEmpresaML";
import Icone from "@/components/Icone";

export const dynamic = "force-dynamic";
export const metadata = { title: "Publicar anúncios" };

/** Produtos que ainda não estão no marketplace: publicar um a um (com revisão) ou vários de uma vez. */
export default async function PublicarCanal({ params, searchParams }: { params: Promise<{ canal: string }>; searchParams: Promise<{ q?: string; todos?: string; pp?: string }> }) {
  const info = canalPorSlug((await params).canal);
  if (!info?.recursos.publicar) notFound();
  const CANAL = info.canal, RAIZ = `/marketplaces/${info.slug}`, BASE = `${RAIZ}/publicar`;
  await exigirArea(BASE);
  const sp = await searchParams;
  const { r, liberado, empresaCanal } = await lojaDoCanal(CANAL);
  const titulo = `Publicar ${noCanal(info)}`;
  const trilha = [{ rotulo: "Vendas", href: "/vendas" }, { rotulo: "Marketplaces", href: "/marketplaces" }, { rotulo: info.nome, href: RAIZ }, { rotulo: "Publicar" }];
  if (!liberado) return <Pagina titulo={titulo} icone="mais" trilha={trilha}><OutraEmpresaML empresa={empresaCanal} marketplace={info.nome} artigo={info.artigo} /></Pagina>;
  const pp = Math.min(200, Math.max(30, Number(sp.pp) || 50));
  const comEstoque = sp.todos !== "1";
  const where: Prisma.ProdutoWhereInput = {
    ativo: true, possuiVariacoes: false, vendidoSeparadamente: true,
    anunciosMarketplace: { none: { canal: CANAL, ...NAO_ENCERRADO } },
    ...(comEstoque ? { saldos: { some: { quantidade: { gt: 0 } } } } : {}),
    AND: cadaPalavra(sp.q, (p) => [{ nome: contem(p) }, { codigo: contem(p) }, { gtin: contem(p) }]),
  };
  const [produtos, total] = await Promise.all([
    prisma.produto.findMany({ where, orderBy: { nome: "asc" }, take: pp, select: { id: true, codigo: true, nome: true, precoVenda: true, custo: true, ncm: true, peso: true, pesoBruto: true, altura: true } }),
    prisma.produto.count({ where }),
  ]);
  const fotos = new Map((await prisma.anexo.groupBy({ by: ["entidadeId"], where: { entidade: "FOTO_PRODUTO", entidadeId: { in: produtos.map((p) => p.id) } }, _count: true })).map((g) => [g.entidadeId, g._count]));
  const disp = new Map(await naLoja(r?.empresaId ?? null, () => Promise.all(produtos.map(async (p) => [p.id, await disponivel(p.id)] as const))));
  const url = (extra: Record<string, string>) => `${BASE}?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(comEstoque ? {} : { todos: "1" }), ...extra })}`;

  return (
    <Pagina titulo={titulo} icone="mais" trilha={trilha}>
      {!r?.refreshTokenCifrado && <p className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">Conecte {info.artigo} {info.nome} em <Link href={RAIZ} className="underline">Marketplaces › {info.nome}</Link> antes de publicar.</p>}
      <p className="mb-3 max-w-5xl text-[13px] text-slate-600">
        Produtos ativos que ainda não têm anúncio {noCanal(info)}. <b>Publicar marcados</b> faz tudo sozinho: categoria sugerida pelo marketplace, fotos, descrição, peso e medidas do cadastro, estoque disponível
        e o preço de venda (ou o preço da margem mínima de {Number(r?.margemMinimaPct ?? 10)}%, se for maior). Se a categoria pedir algum dado que o cadastro não tem,
        o produto fica de fora e você publica pelo <b>Revisar</b>. Foto e peso são obrigatórios. O anúncio passa pela revisão {info.artigo === "o" ? "do" : "da"} {info.nome} antes de ir ao ar.
      </p>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <form className="flex items-center gap-2">
          {!comEstoque && <input type="hidden" name="todos" value="1" />}
          <input name="q" defaultValue={sp.q} placeholder="Nome, código ou código de barras" className="campo h-8 w-72 text-[13px]" />
          <button className="btn-sec h-8 text-[12px]">Buscar</button>
        </form>
        <Link href={`${BASE}?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(comEstoque ? { todos: "1" } : {}) })}`} className="text-[13px] text-marca underline">{comEstoque ? "Mostrar também sem estoque" : "Só com estoque"}</Link>
      </div>
      <FormSelecao cada={publicarLoteCanalAcao} titulo={titulo} botao="Publicar marcados" unidade="produtos" resumo="{ok} produto(s) publicado(s)." voltar={`${RAIZ}/anuncios`}
        confirmar={`Publicar os produtos marcados ${noCanal(info)}? Os anúncios vão para a revisão do marketplace na hora.`}>
        <div className="cartao overflow-x-auto">
          <table className="tabela">
            <thead><tr><th className="w-8"></th><th>Código</th><th>Produto</th><th className="text-right">Preço de venda</th><th className="text-right">Custo</th><th className="text-right">Disponível</th><th>Cadastro</th><th className="w-28 text-right">Ações</th></tr></thead>
            <tbody>
              {produtos.map((p) => {
                const nFotos = fotos.get(p.id) ?? 0;
                const peso = Number(p.pesoBruto ?? 0) || Number(p.peso ?? 0);
                const faltas = [!nFotos && "sem foto", !peso && "sem peso", !(disp.get(p.id) ?? 0) && "sem estoque", !p.ncm && "sem NCM", !Number(p.altura ?? 0) && "sem medidas"].filter(Boolean) as string[];
                return (
                  <tr key={p.id}>
                    <td><input type="checkbox" name="ids" value={`${CANAL}:${p.id}`} disabled={!nFotos || !peso || !(disp.get(p.id) ?? 0)} /></td>
                    <td className="font-mono text-[13px]">{p.codigo}</td>
                    <td><Link href={`/produtos/${p.id}`} className="sublinhado">{p.nome}</Link></td>
                    <td className="text-right">{brl(p.precoVenda)}</td>
                    <td className="text-right">{Number(p.custo) ? brl(p.custo) : <span className="text-amber-700">sem custo</span>}</td>
                    <td className="text-right">{disp.get(p.id) ?? 0}</td>
                    <td className="text-[12px]">{faltas.length ? <span className="text-amber-700">{faltas.join(" · ")}</span> : <span className="text-emerald-700">completo · {nFotos} foto(s)</span>}</td>
                    <td className="text-right"><Link href={`${BASE}/${p.id}`} className="btn-sec h-8 text-[12px]"><Icone nome="editar" size={13} /> Revisar</Link></td>
                  </tr>
                );
              })}
              {!produtos.length && <tr><td colSpan={8} className="py-8 text-center text-slate-500">Nenhum produto para publicar{comEstoque ? " com estoque" : ""}.</td></tr>}
            </tbody>
          </table>
          <RodapeLista total={total} mostrando={produtos.length} mais={url({ pp: String(pp * 2) })} />
        </div>
      </FormSelecao>
    </Pagina>
  );
}
