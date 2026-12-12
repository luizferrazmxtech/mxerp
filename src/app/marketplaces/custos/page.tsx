import { exigirArea } from "@/lib/auth/atual";
import { prisma } from "@/lib/db";
import { lojaDoML } from "@/lib/marketplaces/lojaML";
import { custoDoProduto } from "@/lib/marketplaces/custosML";
import { Pagina } from "@/components/ui/Pagina";
import CalculadoraML from "@/components/marketplaces/CalculadoraML";
import OutraEmpresaML from "@/components/marketplaces/OutraEmpresaML";
import Link from "@/components/Link";

export const dynamic = "force-dynamic";
export const metadata = { title: "Calculadora de preço do Mercado Livre" };

export default async function CustosML({ searchParams }: { searchParams: Promise<{ anuncio?: string; produto?: string }> }) {
  await exigirArea("/marketplaces/custos");
  const sp = await searchParams;
  const { r, liberado, empresaML } = await lojaDoML();
  const trilha = [{ rotulo: "Vendas", href: "/vendas" }, { rotulo: "Marketplaces", href: "/marketplaces" }, { rotulo: "Calculadora de preço" }];
  if (!liberado) return <Pagina titulo="Calculadora de preço" icone="caixa" trilha={trilha}><OutraEmpresaML empresa={empresaML} /></Pagina>;
  const a = sp.anuncio ? await prisma.anuncioMarketplace.findUnique({ where: { id: sp.anuncio } }) : null;
  const produtoId = a?.produtoId ?? sp.produto ?? null;
  const p = produtoId ? await prisma.produto.findUnique({ where: { id: produtoId }, select: { id: true, codigo: true, nome: true, precoVenda: true } }) : null;
  const custo = p ? await custoDoProduto(p.id) : 0;
  const margem = Number(r?.margemMinimaPct ?? 10);
  return (
    <Pagina titulo="Calculadora de preço do Mercado Livre" icone="caixa" trilha={trilha}>
      {!r?.refreshTokenCifrado && <p className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">Conecte o Mercado Livre em <Link href="/marketplaces/mercado-livre" className="underline">Marketplaces › Mercado Livre</Link>: a tarifa e o frete vêm da conta.</p>}
      <p className="mb-3 max-w-4xl text-[13px] text-slate-600">
        A tarifa (comissão e custo fixo) e o frete vêm do Mercado Livre para o preço, a categoria e o tipo de anúncio. Imposto, embalagem, outros custos e margem mínima estão em{" "}
        <Link href="/marketplaces/mercado-livre" className="text-marca underline">Mercado Livre › Custos e anúncios</Link>.
      </p>
      <CalculadoraML margemMinima={margem} inicial={{
        preco: a?.preco != null ? Number(a.preco).toFixed(2) : p ? Number(p.precoVenda).toFixed(2) : "", custo: custo ? custo.toFixed(2) : "",
        tipo: a?.tipoAnuncio ?? r?.tipoAnuncioPadrao ?? "gold_special", categoriaId: a?.categoriaId ?? "", anuncioId: a?.anuncioId ?? "", produtoId: produtoId ?? "",
        titulo: a?.titulo ?? (p ? `${p.codigo} · ${p.nome}` : ""), margem: String(margem),
      }} />
    </Pagina>
  );
}
