import { notFound } from "next/navigation";
import Link from "@/components/Link";
import { prisma } from "@/lib/db";
import Icone from "@/components/Icone";
import { Pagina } from "@/components/ui/Pagina";
import BotaoAcao from "@/components/ui/BotaoAcao";
import { cancelarVistoriaAcao } from "@/lib/veiculos/acoes";
import { exigirLojaDeVeiculos } from "@/lib/veiculos/guarda";
import { situacaoVistoria } from "@/lib/veiculos/negocio";
import { daLojaAtual } from "@/lib/veiculos/precos";
import { VISTORIA_VAZIA, tituloVistoria, vistoriaParaForm } from "@/lib/veiculos/vistorias";
import { trocaDaVistoria } from "@/lib/veiculos/troca";
import FormVistoria from "./FormVistoria";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export default async function PaginaFormVistoria({ id }: { id?: string }) {
  await exigirLojaDeVeiculos();
  const v = id ? await daLojaAtual(await prisma.vistoria.findUnique({ where: { id }, include: { cliente: { select: { id: true, nome: true } }, pagamentos: { select: { negociacao: { select: { id: true, numero: true, situacao: true } } } } } })) : null;
  if (id && !v) notFound();
  const fotos = id ? await prisma.anexo.findMany({ where: { entidade: "FOTO_VISTORIA", entidadeId: id }, orderBy: [{ ordem: "asc" }, { createdAt: "asc" }], select: { id: true } }) : [];
  const sit = v ? situacaoVistoria(v.situacao) : null;
  const propostas = v?.pagamentos.map((p) => p.negociacao).filter((n) => n.situacao !== "CANCELADA") ?? [];
  const cancelada = v?.situacao === "CANCELADA";
  const troca = v ? await trocaDaVistoria(v) : null;
  return (
    <Pagina titulo={v ? `Vistoria nº ${v.numero}` : "Nova vistoria"} icone="vistoria" voltar={v ? "/veiculos/vistorias" : undefined}
      trilha={[{ rotulo: "Veículos", href: "/veiculos" }, { rotulo: "Vistorias", href: "/veiculos/vistorias" }, { rotulo: v ? `Nº ${v.numero}` : "Adicionar" }]}
      acoes={v && sit && <span className={`rounded border px-2 py-0.5 text-[12px] font-semibold ${sit.classe}`}>{sit.nome}</span>}>
      {v && (
        <div className="no-print mb-3 flex flex-wrap items-center gap-2">
          <span className="text-[13px] text-slate-600">{tituloVistoria(v)} · avaliado por {v.avaliadorNome ?? "—"}</span>
          {propostas.map((n) => <Link key={n.id} href={`/veiculos/negociacoes/${n.id}`} className="rounded border border-sky-300 bg-sky-50 px-2 py-0.5 text-[12px] text-sky-700 hover:underline">Na proposta nº {n.numero}</Link>)}
          <div className="ml-auto flex flex-wrap gap-2">
            {v.produtoId
              ? <Link href={`/produtos/${v.produtoId}`} className="btn-sec"><Icone nome="veiculo" size={14} /> Ver no estoque</Link>
              : v.situacao === "CONCLUIDA" && <Link href={`/veiculos/adicionar?vistoria=${v.id}`} className="btn-sec"><Icone nome="mais" size={14} /> Dar entrada no estoque</Link>}
            {!cancelada && !v.produtoId && <BotaoAcao acao={cancelarVistoriaAcao.bind(null, v.id)} confirmar={`Cancelar a vistoria nº ${v.numero}?`} icone="fechar" className="btn-sec text-red-600">Cancelar vistoria</BotaoAcao>}
          </div>
        </div>
      )}
      {v && troca && (
        <div className={`no-print mb-3 rounded border px-3 py-2 text-[13px] ${v.produtoId ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-amber-300 bg-amber-50 text-amber-900"}`}>
          <b>Recebido na troca</b> da <Link href={`/vendas/${troca.venda.id}`} className="font-semibold underline">venda nº {troca.venda.numero}</Link> por <b>{brl(troca.valor)}</b>.{" "}
          {troca.conta
            ? <>O financeiro lançou a <Link href={`/financeiro/lancamentos/${troca.conta.id}`} className="font-semibold underline">conta a pagar ao cliente</Link> e compensou com a conta a receber da venda, sem movimento de caixa.</>
            : <>A conta a pagar ao cliente é lançada quando a venda gerar o financeiro com a forma Troca / Permuta.</>}{" "}
          {v.produtoId ? "O veículo já está no estoque." : <><b>Falta dar entrada no estoque</b> para ele ficar à venda.</>}
        </div>
      )}
      <FormVistoria inicial={v ? vistoriaParaForm(v) : VISTORIA_VAZIA()} id={id} cliente={v?.cliente} fotos={fotos.map((f) => f.id)} travada={cancelada} />
    </Pagina>
  );
}
