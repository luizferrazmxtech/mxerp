import { notFound } from "next/navigation";
import { exigirArea } from "@/lib/auth/atual";
import { lojaDaShopee } from "@/lib/marketplaces/lojaShopee";
import { produtoParaShopee } from "@/lib/marketplaces/anunciosShopee";
import { impostoPct } from "@/lib/marketplaces/custosML";
import { faixasDaIntegracao } from "@/lib/marketplaces/shopee";
import { Pagina } from "@/components/ui/Pagina";
import FormPublicarShopee from "@/components/marketplaces/FormPublicarShopee";
import OutraEmpresaML from "@/components/marketplaces/OutraEmpresaML";
import Link from "@/components/Link";

export const dynamic = "force-dynamic";
export const metadata = { title: "Publicar na Shopee" };

export default async function PublicarProdutoShopee({ params }: { params: Promise<{ id: string }> }) {
  await exigirArea("/marketplaces/shopee/publicar");
  const { id } = await params;
  const { r, liberado, empresaShopee } = await lojaDaShopee();
  const trilha = [{ rotulo: "Shopee", href: "/marketplaces/shopee" }, { rotulo: "Publicar", href: "/marketplaces/shopee/publicar" }, { rotulo: "Revisar" }];
  if (!liberado) return <Pagina titulo="Publicar na Shopee" icone="mais" trilha={trilha}><OutraEmpresaML empresa={empresaShopee} marketplace="Shopee" /></Pagina>;
  const p = await produtoParaShopee(id).catch(() => null);
  if (!p) notFound();
  const imp = await impostoPct(r);
  return (
    <Pagina titulo={`Publicar na Shopee: ${p.nome}`} icone="mais" trilha={trilha} voltar="/marketplaces/shopee/publicar">
      {p.publicado.length > 0 && (
        <p className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-900">
          Este produto já tem anúncio na Shopee: {p.publicado.map((a) => a.permalink ? <a key={a.anuncioId} href={a.permalink} target="_blank" rel="noreferrer" className="mr-2 underline">{a.anuncioId}</a> : <span key={a.anuncioId} className="mr-2">{a.anuncioId}</span>)}
          <Link href="/marketplaces/shopee/anuncios" className="underline">ver anúncios</Link>
        </p>
      )}
      <FormPublicarShopee p={p} margemMinima={Number(r?.margemMinimaPct ?? 10)}
        fixos={{ impostoPct: imp.pct, embalagem: Number(r?.embalagemCusto ?? 0), outrosPct: Number(r?.outrosCustosPct ?? 0), faixas: faixasDaIntegracao(r), extra: Number(r?.tarifaExtraItem ?? 0) }} />
    </Pagina>
  );
}
