import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { ROTULO_PAPEL } from "@/lib/auth/permissoes";
import { lerPapelPorLoja } from "@/lib/auth/papelLoja";
import { Pagina } from "@/components/ui/Pagina";
import FormEmpresasUsuario from "./FormEmpresasUsuario";

export const dynamic = "force-dynamic";
export const metadata = { title: "Empresas do usuário" };

const cnpjFmt = (c: string) => c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");

export default async function EmpresasUsuario({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [u, empresas] = await Promise.all([
    prisma.usuario.findUnique({ where: { id }, select: { id: true, nome: true, email: true, papel: true, lojas: true, papelPorLoja: true } }),
    prisma.empresa.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, razaoSocial: true, nomeFantasia: true, cnpj: true, ativa: true } }),
  ]);
  if (!u) notFound();
  const lojas = empresas.map((e) => ({ id: e.id, nome: e.nomeFantasia || e.razaoSocial, cnpj: cnpjFmt(e.cnpj), ativa: e.ativa }));
  return (
    <Pagina titulo="Empresas do usuário" icone="lojas" voltar="/usuarios"
      trilha={[{ rotulo: "Usuários", href: "/usuarios" }, { rotulo: u.nome }, { rotulo: "Empresas" }]}>
      <FormEmpresasUsuario
        usuario={{ id: u.id, nome: u.nome, email: u.email ?? "", papel: u.papel, lojas: u.lojas.filter((l) => lojas.some((x) => x.id === l)), papelPorLoja: lerPapelPorLoja(u.papelPorLoja) }}
        lojas={lojas} papeis={Object.entries(ROTULO_PAPEL) as [string, string][]} />
    </Pagina>
  );
}
