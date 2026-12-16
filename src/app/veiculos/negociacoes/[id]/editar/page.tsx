import PaginaFormNegociacao from "@/components/veiculos/PaginaFormNegociacao";

export const dynamic = "force-dynamic";
export const metadata = { title: "Editar proposta" };

export default async function Editar({ params }: { params: Promise<{ id: string }> }) {
  return <PaginaFormNegociacao id={(await params).id} />;
}
