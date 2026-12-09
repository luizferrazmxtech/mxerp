import { prisma } from "@/lib/db";
import { exigirUsuario } from "@/lib/auth/atual";
import { lojaAtualId } from "@/lib/empresa/loja";
import { Pagina } from "@/components/ui/Pagina";
import FormNbsServicos from "@/components/itens/FormNbsServicos";
import { nbsValida } from "@/lib/fiscal/nbs";

export const dynamic = "force-dynamic";
export const metadata = { title: "NBS dos serviços" };

/** Serviços ativos sem NBS (obrigatória na NFS-e), com a sugestão pelo código de tributação nacional. */
export default async function NbsServicos() {
  await exigirUsuario(["ADMIN", "GERENTE", "OPERADOR"]);
  const loja = await lojaAtualId();
  const todos = await prisma.servico.findMany({
    where: { ativo: true, ...(loja ? { OR: [{ lojas: { has: loja } }, { lojas: { isEmpty: true } }] } : {}) },
    orderBy: { nome: "asc" }, select: { id: true, codigo: true, nome: true, descricao: true, atividade: true, codigoTributacaoNacional: true, codigoNbs: true },
  });
  // NBS já usadas por código de tributação nacional (para sugerir nos códigos fora da tabela)
  const usadas: Record<string, Record<string, number>> = {};
  for (const s of todos) {
    if (!s.codigoTributacaoNacional || !nbsValida(s.codigoNbs)) continue;
    const m = (usadas[s.codigoTributacaoNacional] ??= {});
    m[s.codigoNbs!] = (m[s.codigoNbs!] ?? 0) + 1;
  }
  const linhas = todos.filter((s) => !nbsValida(s.codigoNbs)).map((s) => ({
    id: s.id, codigo: s.codigo, nome: s.nome, cTribNac: s.codigoTributacaoNacional, texto: [s.nome, s.descricao, s.atividade].filter(Boolean).join(" "),
  }));
  return (
    <Pagina titulo="NBS dos serviços" icone="servicos" trilha={[{ rotulo: "Serviços", href: "/servicos" }, { rotulo: "NBS dos serviços" }]}>
      <p className="mb-3 text-[13px] text-slate-600">
        A NFS-e exige o código NBS de cada serviço (reforma tributária, IBS/CBS). {linhas.length ? `${linhas.length} serviço(s) ativo(s) sem NBS.` : ""}
      </p>
      <FormNbsServicos linhas={linhas} usadas={usadas} />
    </Pagina>
  );
}
