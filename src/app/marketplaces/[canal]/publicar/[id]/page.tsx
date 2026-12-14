import { notFound } from "next/navigation";
import { exigirArea } from "@/lib/auth/atual";
import { lojaDoCanal } from "@/lib/marketplaces/motor/loja";
import { produtoParaPublicar } from "@/lib/marketplaces/motor/anuncios";
import { fixosDoCanal } from "@/lib/marketplaces/motor/motor";
import { canalPorSlug, noCanal } from "@/lib/marketplaces/motor/canais";
import { Pagina } from "@/components/ui/Pagina";
import FormPublicarCanal from "@/components/marketplaces/FormPublicarCanal";
import OutraEmpresaML from "@/components/marketplaces/OutraEmpresaML";
import Link from "@/components/Link";

export const dynamic = "force-dynamic";
export const metadata = { title: "Publicar anúncio" };

export default async function PublicarProdutoCanal({ params }: { params: Promise<{ canal: string; id: string }> }) {
  const { canal, id } = await params;
  const info = canalPorSlug(canal);
  if (!info?.recursos.publicar) notFound();
  const RAIZ = `/marketplaces/${info.slug}`;
  await exigirArea(`${RAIZ}/publicar`);
  const { r, liberado, empresaCanal } = await lojaDoCanal(info.canal);
  const trilha = [{ rotulo: info.nome, href: RAIZ }, { rotulo: "Publicar", href: `${RAIZ}/publicar` }, { rotulo: "Revisar" }];
  if (!liberado) return <Pagina titulo={`Publicar ${noCanal(info)}`} icone="mais" trilha={trilha}><OutraEmpresaML empresa={empresaCanal} marketplace={info.nome} artigo={info.artigo} /></Pagina>;
  const p = await produtoParaPublicar(info.canal, id).catch(() => null);
  if (!p) notFound();
  const fixos = await fixosDoCanal(info.canal, r);
  return (
    <Pagina titulo={`Publicar ${noCanal(info)}: ${p.nome}`} icone="mais" trilha={trilha} voltar={`${RAIZ}/publicar`}>
      {p.publicado.length > 0 && (
        <p className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-900">
          Este produto já tem anúncio {noCanal(info)}: {p.publicado.map((a) => a.permalink ? <a key={a.anuncioId} href={a.permalink} target="_blank" rel="noreferrer" className="mr-2 underline">{a.anuncioId}</a> : <span key={a.anuncioId} className="mr-2">{a.anuncioId}</span>)}
          <Link href={`${RAIZ}/anuncios`} className="underline">ver anúncios</Link>
        </p>
      )}
      <FormPublicarCanal canal={info.canal} p={p} margemMinima={Number(r?.margemMinimaPct ?? 10)} fixos={fixos} />
    </Pagina>
  );
}
