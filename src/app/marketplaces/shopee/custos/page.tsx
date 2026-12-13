import { exigirArea } from "@/lib/auth/atual";
import { prisma } from "@/lib/db";
import { lojaDaShopee } from "@/lib/marketplaces/lojaShopee";
import { custoDoProduto, impostoPct } from "@/lib/marketplaces/custosML";
import { faixasDaIntegracao } from "@/lib/marketplaces/shopee";
import { Pagina } from "@/components/ui/Pagina";
import CalculadoraShopee from "@/components/marketplaces/CalculadoraShopee";
import OutraEmpresaML from "@/components/marketplaces/OutraEmpresaML";
import Link from "@/components/Link";

export const dynamic = "force-dynamic";
export const metadata = { title: "Calculadora de preço da Shopee" };

export default async function CustosShopee({ searchParams }: { searchParams: Promise<{ anuncio?: string; produto?: string }> }) {
  await exigirArea("/marketplaces/shopee/custos");
  const sp = await searchParams;
  const { r, liberado, empresaShopee } = await lojaDaShopee();
  const trilha = [{ rotulo: "Vendas", href: "/vendas" }, { rotulo: "Marketplaces", href: "/marketplaces" }, { rotulo: "Shopee", href: "/marketplaces/shopee" }, { rotulo: "Calculadora" }];
  if (!liberado) return <Pagina titulo="Calculadora de preço da Shopee" icone="caixa" trilha={trilha}><OutraEmpresaML empresa={empresaShopee} marketplace="Shopee" /></Pagina>;
  const a = sp.anuncio ? await prisma.anuncioMarketplace.findUnique({ where: { id: sp.anuncio } }) : null;
  const produtoId = a?.produtoId ?? sp.produto ?? null;
  const p = produtoId ? await prisma.produto.findUnique({ where: { id: produtoId }, select: { id: true, codigo: true, nome: true, precoVenda: true } }) : null;
  const [custo, imp] = await Promise.all([p ? custoDoProduto(p.id) : 0, impostoPct(r)]);
  const margem = Number(r?.margemMinimaPct ?? 10);
  return (
    <Pagina titulo="Calculadora de preço da Shopee" icone="caixa" trilha={trilha}>
      <p className="mb-3 max-w-4xl text-[13px] text-slate-600">
        Comissão e taxa fixa pela tabela da configuração (frete grátis incluso). Imposto, embalagem, outros custos, margem mínima e a tabela estão em{" "}
        <Link href="/marketplaces/shopee" className="text-marca underline">Marketplaces › Shopee</Link>. O lucro de cada pedido usa o repasse real da Shopee.
      </p>
      <CalculadoraShopee margemMinima={margem}
        fixos={{ impostoPct: imp.pct, impostoOrigem: imp.origem, embalagem: Number(r?.embalagemCusto ?? 0), outrosPct: Number(r?.outrosCustosPct ?? 0), faixas: faixasDaIntegracao(r), extra: Number(r?.tarifaExtraItem ?? 0) }}
        inicial={{
          preco: a?.preco != null ? Number(a.preco).toFixed(2) : p ? Number(p.precoVenda).toFixed(2) : "", custo: custo ? custo.toFixed(2) : "",
          titulo: a?.titulo ?? (p ? `${p.codigo} · ${p.nome}` : ""), margem: String(margem),
        }} />
    </Pagina>
  );
}
