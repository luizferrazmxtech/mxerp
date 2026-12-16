import PaginaFormNegociacao from "@/components/veiculos/PaginaFormNegociacao";

export const dynamic = "force-dynamic";
export const metadata = { title: "Nova proposta" };

export default async function Adicionar({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  return <PaginaFormNegociacao veiculoId={sp.veiculo} vistoriaId={sp.vistoria} />;
}
