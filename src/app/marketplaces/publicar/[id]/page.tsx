import { notFound } from "next/navigation";
import { exigirArea } from "@/lib/auth/atual";
import { lojaDoML } from "@/lib/marketplaces/lojaML";
import { produtoParaPublicar } from "@/lib/marketplaces/publicarML";
import { Pagina } from "@/components/ui/Pagina";
import FormPublicarML from "@/components/marketplaces/FormPublicarML";
import OutraEmpresaML from "@/components/marketplaces/OutraEmpresaML";
import Link from "@/components/Link";

export const dynamic = "force-dynamic";
export const metadata = { title: "Publicar no Mercado Livre" };

export default async function PublicarProdutoML({ params }: { params: Promise<{ id: string }> }) {
  await exigirArea("/marketplaces/publicar");
  const { id } = await params;
  const { r, liberado, empresaML } = await lojaDoML();
  const trilha = [{ rotulo: "Marketplaces", href: "/marketplaces" }, { rotulo: "Publicar", href: "/marketplaces/publicar" }, { rotulo: "Revisar" }];
  if (!liberado) return <Pagina titulo="Publicar no Mercado Livre" icone="mais" trilha={trilha}><OutraEmpresaML empresa={empresaML} /></Pagina>;
  const p = await produtoParaPublicar(id).catch(() => null);
  if (!p) notFound();
  return (
    <Pagina titulo={`Publicar: ${p.nome}`} icone="mais" trilha={trilha} voltar="/marketplaces/publicar">
      {p.publicado.length > 0 && (
        <p className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-900">
          Este produto já tem anúncio: {p.publicado.map((a) => a.permalink ? <a key={a.anuncioId} href={a.permalink} target="_blank" rel="noreferrer" className="mr-2 underline">{a.anuncioId}</a> : <span key={a.anuncioId} className="mr-2">{a.anuncioId}</span>)}
          <Link href="/marketplaces/anuncios" className="underline">ver anúncios</Link>
        </p>
      )}
      <FormPublicarML p={p} tipoPadrao={r?.tipoAnuncioPadrao ?? "gold_special"} margemMinima={Number(r?.margemMinimaPct ?? 10)} />
    </Pagina>
  );
}
