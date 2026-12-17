import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { situacaoDaTabela } from "@/lib/itens/preencherTabela";
import { Pagina } from "@/components/ui/Pagina";
import { FormPreencherTabela, FormTipoValor } from "./FormsAuxiliares";

export default async function PaginaFormTipoValor({ id, nova }: { id?: string; nova?: boolean }) {
  const empresas = await prisma.empresa.findMany({ select: { id: true, nomeFantasia: true, razaoSocial: true } });
  const t = id ? await prisma.tipoValor.findUnique({ where: { id } }) : null;
  if (id && !t) notFound();
  const outras = t ? await prisma.tipoValor.findMany({ where: { id: { not: t.id } }, orderBy: [{ padrao: "desc" }, { nome: "asc" }], select: { id: true, nome: true, padrao: true } }) : [];
  const acao = id ? "Editar" : "Adicionar";
  return (
    <Pagina titulo={`${acao} valor de venda`} trilha={[{ rotulo: "Valores de venda", href: "/valores-venda" }, { rotulo: acao }]}>
      {t && nova && <FormPreencherTabela t={{ id: t.id, nome: t.nome, lucro: Number(t.lucro) }} outras={outras} situacao={await situacaoDaTabela(t.id)} nova />}
      <FormTipoValor t={t ? { ...t, lucro: Number(t.lucro) } : undefined} lojas={empresas.map((e) => ({ id: e.id, nome: e.nomeFantasia || e.razaoSocial }))} />
      {t && !nova && <FormPreencherTabela t={{ id: t.id, nome: t.nome, lucro: Number(t.lucro) }} outras={outras} situacao={await situacaoDaTabela(t.id)} />}
    </Pagina>
  );
}
