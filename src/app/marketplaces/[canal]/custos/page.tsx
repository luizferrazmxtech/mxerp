import { notFound } from "next/navigation";
import { exigirArea } from "@/lib/auth/atual";
import { prisma } from "@/lib/db";
import { lojaDoCanal } from "@/lib/marketplaces/motor/loja";
import { fixosDoCanal } from "@/lib/marketplaces/motor/motor";
import { canalPorSlug, doCanal } from "@/lib/marketplaces/motor/canais";
import { custoDoProduto } from "@/lib/marketplaces/custosML";
import { Pagina } from "@/components/ui/Pagina";
import CalculadoraCanal from "@/components/marketplaces/CalculadoraCanal";
import OutraEmpresaML from "@/components/marketplaces/OutraEmpresaML";
import Link from "@/components/Link";

export const dynamic = "force-dynamic";
export const metadata = { title: "Calculadora de preço" };

export default async function CustosCanal({ params, searchParams }: { params: Promise<{ canal: string }>; searchParams: Promise<{ anuncio?: string; produto?: string }> }) {
  const info = canalPorSlug((await params).canal);
  if (!info) notFound();
  const RAIZ = `/marketplaces/${info.slug}`;
  await exigirArea(`${RAIZ}/custos`);
  const sp = await searchParams;
  const { r, liberado, empresaCanal } = await lojaDoCanal(info.canal);
  const titulo = `Calculadora de preço ${doCanal(info)}`;
  const trilha = [{ rotulo: "Vendas", href: "/vendas" }, { rotulo: "Marketplaces", href: "/marketplaces" }, { rotulo: info.nome, href: RAIZ }, { rotulo: "Calculadora" }];
  if (!liberado) return <Pagina titulo={titulo} icone="caixa" trilha={trilha}><OutraEmpresaML empresa={empresaCanal} marketplace={info.nome} artigo={info.artigo} /></Pagina>;
  const a = sp.anuncio ? await prisma.anuncioMarketplace.findUnique({ where: { id: sp.anuncio } }) : null;
  const produtoId = a?.produtoId ?? sp.produto ?? null;
  const p = produtoId ? await prisma.produto.findUnique({ where: { id: produtoId }, select: { id: true, codigo: true, nome: true, precoVenda: true } }) : null;
  const [custo, fixos] = await Promise.all([p ? custoDoProduto(p.id) : 0, fixosDoCanal(info.canal, r)]);
  const margem = Number(r?.margemMinimaPct ?? 10);
  return (
    <Pagina titulo={titulo} icone="caixa" trilha={trilha}>
      <p className="mb-3 max-w-4xl text-[13px] text-slate-600">
        Tarifa pela tabela da configuração ({info.faixasAjuda.split(".")[0].toLowerCase()}). Imposto, embalagem, outros custos, margem mínima e a tabela estão em{" "}
        <Link href={RAIZ} className="text-marca underline">Marketplaces › {info.nome}</Link>. O lucro de cada pedido usa o repasse real.
      </p>
      <CalculadoraCanal nome={doCanal(info)} margemMinima={margem} fixos={fixos}
        inicial={{
          preco: a?.preco != null ? Number(a.preco).toFixed(2) : p ? Number(p.precoVenda).toFixed(2) : "", custo: custo ? custo.toFixed(2) : "",
          titulo: a?.titulo ?? (p ? `${p.codigo} · ${p.nome}` : ""), margem: String(margem),
        }} />
    </Pagina>
  );
}
