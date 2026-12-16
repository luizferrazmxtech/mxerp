import Link from "@/components/Link";
import { prisma } from "@/lib/db";
import { Pagina } from "@/components/ui/Pagina";
import BarraCadastro, { AcoesLinha } from "@/components/ui/BarraCadastro";
import BotaoExcluir from "@/components/ui/BotaoExcluir";
import RodapeLista from "@/components/itens/RodapeLista";
import { excluirFinanceiraAcao } from "@/lib/veiculos/acoes";
import { exigirLojaDeVeiculos } from "@/lib/veiculos/guarda";
import { lerCoeficientes, lerRetornos } from "@/lib/veiculos/negocio";
import { num2 } from "@/lib/ui/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Financeiras" };

export default async function Financeiras({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  await exigirLojaDeVeiculos();
  const lista = await prisma.financeira.findMany({ where: sp.q ? { nome: { contains: sp.q, mode: "insensitive" } } : {}, orderBy: [{ ativo: "desc" }, { nome: "asc" }], include: { _count: { select: { pagamentos: true } } } });
  return (
    <Pagina titulo="Financeiras" icone="financeiro" trilha={[{ rotulo: "Veículos", href: "/veiculos" }, { rotulo: "Financeiras" }]}>
      <BarraCadastro base="/veiculos/financeiras" params={sp} adicionar={{ href: "/veiculos/financeiras/adicionar", rotulo: "Adicionar financeira" }} placeholder="Buscar financeira" avancada={false} />
      <div className="cartao overflow-x-auto">
        <table className="tabela">
          <thead><tr><th>Financeira</th><th>Retornos (% da loja)</th><th className="w-56">Prazos (meses)</th><th className="w-36 text-right">Coeficientes</th><th className="w-28 text-right">Propostas</th><th className="w-24">Situação</th><th className="w-24 text-right">Ações</th></tr></thead>
          <tbody>
            {lista.map((f) => {
              const retornos = lerRetornos(f.retornos), total = retornos.length * f.prazos.length, preenchidos = Object.keys(lerCoeficientes(f.coeficientes)).length;
              return (
                <tr key={f.id} className={f.ativo ? "" : "text-slate-400"}>
                  <td><Link href={`/veiculos/financeiras/${f.id}`} className="font-semibold hover:underline">{f.nome}</Link>{f.contato && <div className="text-[11px] text-slate-500">{[f.contato, f.telefone].filter(Boolean).join(" · ")}</div>}</td>
                  <td><div className="flex flex-wrap gap-1">{retornos.map((r) => <span key={r.codigo} className="rounded border border-slate-300 bg-white px-1.5 py-px text-[11px]"><b>{r.codigo}</b> {num2(r.percentual)}%</span>)}</div></td>
                  <td>{f.prazos.join(", ")}</td>
                  <td className={`text-right ${preenchidos < total ? "text-amber-700" : ""}`}>{preenchidos} de {total}</td>
                  <td className="text-right">{f._count.pagamentos}</td>
                  <td><span className={`inline-block rounded border px-1.5 py-px text-[11px] font-semibold ${f.ativo ? "border-emerald-300 bg-emerald-50 text-emerald-700" : "border-slate-300 bg-slate-100 text-slate-500"}`}>{f.ativo ? "Ativa" : "Inativa"}</span></td>
                  <td><AcoesLinha editar={`/veiculos/financeiras/${f.id}`} excluir={<BotaoExcluir acao={excluirFinanceiraAcao.bind(null, f.id)} pergunta={`Excluir a financeira ${f.nome}? Se ela já estiver em alguma proposta, fica só inativa.`} />} /></td>
                </tr>
              );
            })}
            {!lista.length && <tr><td colSpan={7} className="py-10 text-center text-slate-500">Nenhuma financeira cadastrada. Cadastre os bancos parceiros com a tabela de retornos e coeficientes para usar nas propostas.</td></tr>}
          </tbody>
        </table>
        <RodapeLista total={lista.length} />
      </div>
    </Pagina>
  );
}
