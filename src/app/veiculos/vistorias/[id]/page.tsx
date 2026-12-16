import PaginaFormVistoria from "@/components/veiculos/PaginaFormVistoria";

export const dynamic = "force-dynamic";
export const metadata = { title: "Vistoria" };

export default async function Editar({ params }: { params: Promise<{ id: string }> }) {
  return <PaginaFormVistoria id={(await params).id} />;
}
