import Link from "@/components/Link";
import { prisma } from "@/lib/db";
import Icone from "@/components/Icone";
import { situacaoNegociacao } from "@/lib/veiculos/negocio";
import { brl, dataSP } from "@/lib/ui/format";

/** Propostas (negociações) do veículo, na lateral da ficha, com o atalho para abrir uma nova. */
export default async function PropostasDoVeiculo({ produtoId }: { produtoId: string }) {
  const propostas = await prisma.negociacao.findMany({
    where: { produtoId, situacao: { not: "CANCELADA" } }, orderBy: [{ data: "desc" }, { numero: "desc" }], take: 10,
    select: { id: true, numero: true, data: true, situacao: true, valorProposta: true, interessado: true, cliente: { select: { nome: true } } },
  });
  return (
    <div className="mt-3 border-t pt-3">
      <div className="mb-1 flex items-center justify-between">
        <b className="text-[13px]">Propostas{propostas.length ? ` (${propostas.length})` : ""}</b>
        {propostas.length > 0 && <Link href={`/veiculos/negociacoes?veiculo=${produtoId}&sit=todas`} className="text-[12px] text-marca hover:underline">ver todas</Link>}
      </div>
      {propostas.map((n) => {
        const s = situacaoNegociacao(n.situacao);
        return (
          <Link key={n.id} href={`/veiculos/negociacoes/${n.id}`} className="-mx-1 flex items-center gap-2 rounded px-1 py-1 text-[12px] hover:bg-slate-50">
            <span className="min-w-0 flex-1"><span className="block truncate">{n.cliente?.nome ?? n.interessado ?? "Sem cliente"}</span><span className="text-slate-500">nº {n.numero} · {dataSP(n.data)}</span></span>
            <span className="text-right"><b>{brl(n.valorProposta)}</b><span className={`ml-auto block w-fit rounded border px-1 text-[10px] font-semibold ${s.classe}`}>{s.nome}</span></span>
          </Link>
        );
      })}
      {!propostas.length && <p className="text-[12px] text-slate-500">Nenhuma proposta para este veículo.</p>}
      <Link href={`/veiculos/negociacoes/adicionar?veiculo=${produtoId}`} className="btn-sec mt-2 w-full justify-center"><Icone nome="negociacao" size={14} /> Nova proposta</Link>
    </div>
  );
}
