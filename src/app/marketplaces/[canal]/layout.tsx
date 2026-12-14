import { notFound } from "next/navigation";
import { atalhos, canalPorSlug } from "@/lib/marketplaces/motor/canais";
import AbasCanal from "@/components/marketplaces/AbasCanal";

/** Todas as telas de um marketplace do motor (/marketplaces/tiktok/...) levam a faixa com as outras telas dele. */
export default async function LayoutCanal({ children, params }: { children: React.ReactNode; params: Promise<{ canal: string }> }) {
  const info = canalPorSlug((await params).canal);
  if (!info) notFound();
  return (
    <>
      <AbasCanal nome={info.nome} icone={info.icone} raiz={`/marketplaces/${info.slug}`} abas={atalhos(info).map((a) => ({ href: a.href, rotulo: a.rotulo, icone: a.icone }))} />
      {children}
    </>
  );
}
