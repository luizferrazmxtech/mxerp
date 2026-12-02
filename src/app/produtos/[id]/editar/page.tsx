import PaginaFormProduto from "@/components/itens/PaginaFormProduto";

export const dynamic = "force-dynamic";
export const metadata = { title: "Editar produto" };

export default async function Editar({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ aba?: string; voltar?: string }> }) {
  const { id } = await params;
  const { aba, voltar } = await searchParams;
  return <PaginaFormProduto id={id} aba={aba} voltar={voltar} />;
}
