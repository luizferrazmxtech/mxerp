import PaginaFormTipoValor from "@/components/itens/PaginaFormTipoValor";

export const dynamic = "force-dynamic";
export const metadata = { title: "Editar valor de venda" };

export default async function Editar({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ nova?: string }> }) {
  return <PaginaFormTipoValor id={(await params).id} nova={(await searchParams).nova === "1"} />;
}
