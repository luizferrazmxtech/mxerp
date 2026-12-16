import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { Pagina } from "@/components/ui/Pagina";
import { financeiraParaForm, type DadosFinanceira } from "@/lib/veiculos/financeiras";
import { exigirLojaDeVeiculos } from "@/lib/veiculos/guarda";
import { PRAZOS_PADRAO, RETORNOS_PADRAO } from "@/lib/veiculos/negocio";
import { daLojaAtual } from "@/lib/veiculos/precos";
import FormFinanceira from "./FormFinanceira";

export default async function PaginaFormFinanceira({ id }: { id?: string }) {
  await exigirLojaDeVeiculos();
  const f = id ? await daLojaAtual(await prisma.financeira.findUnique({ where: { id } })) : null;
  if (id && !f) notFound();
  // financeira nova: a grade já vem com R0 a R6 e os prazos mais comuns, sem números (cada banco tem os seus)
  const inicial: DadosFinanceira = f ? financeiraParaForm(f) : {
    nome: "", cnpj: "", contato: "", telefone: "", email: "", ativo: true, observacoes: "",
    retornos: RETORNOS_PADRAO.map((codigo) => ({ codigo, percentual: codigo === "R0" ? "0" : "" })), prazos: PRAZOS_PADRAO.map(String), coeficientes: {},
  };
  const acao = id ? "Editar" : "Adicionar";
  return (
    <Pagina titulo={`${acao} financeira`} icone="financeiro" trilha={[{ rotulo: "Veículos", href: "/veiculos" }, { rotulo: "Financeiras", href: "/veiculos/financeiras" }, { rotulo: acao }]}>
      <FormFinanceira inicial={inicial} id={id} />
    </Pagina>
  );
}
