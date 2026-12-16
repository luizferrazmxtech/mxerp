import PaginaFormProduto from "@/components/itens/PaginaFormProduto";

export const dynamic = "force-dynamic";
export const metadata = { title: "Adicionar veículo" };

/** Veículo novo no estoque: o cadastro de produto já aberto na aba Veículo, com 1 unidade. */
export default async function AdicionarVeiculo({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  return <PaginaFormProduto veiculo vistoriaId={(await searchParams).vistoria} />;
}
