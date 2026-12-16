import PaginaFormFinanceira from "@/components/veiculos/PaginaFormFinanceira";

export const dynamic = "force-dynamic";
export const metadata = { title: "Editar financeira" };

export default async function Editar({ params }: { params: Promise<{ id: string }> }) {
  return <PaginaFormFinanceira id={(await params).id} />;
}
