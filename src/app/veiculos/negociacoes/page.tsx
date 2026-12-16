import Link from "@/components/Link";
import { usuarioAtual } from "@/lib/auth/atual";
import { pode } from "@/lib/auth/permissoesAcao";
import Icone from "@/components/Icone";
import { Pagina } from "@/components/ui/Pagina";
import BarraCadastro, { AcoesLinha } from "@/components/ui/BarraCadastro";
import { urlCom } from "@/components/ui/BarraLista";
import Paginacao, { POR_PAGINA, paginar } from "@/components/ui/Paginacao";
import Resumo from "@/components/ui/Resumo";
import { exigirLojaDeVeiculos } from "@/lib/veiculos/guarda";
import { NEGOCIACAO_EDITAVEL, TIPOS_PAGAMENTO, situacaoNegociacao } from "@/lib/veiculos/negocio";
import { listarNegociacoes, type LinhaNegociacao } from "@/lib/veiculos/negociacoes";
import { placaFmt } from "@/lib/veiculos/tipos";
import { brl, dataSP } from "@/lib/ui/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Negociações" };

const BASE = "/veiculos/negociacoes";
const CURTO: Record<string, string> = { TROCA: "Troca", FINANCIAMENTO: "Financ.", DINHEIRO: "Dinheiro", PIX: "Pix", TRANSFERENCIA: "Transf.", CARTAO_DEBITO: "Débito", CARTAO_CREDITO: "Crédito", CONSORCIO: "Consórcio", CHEQUE: "Cheque", OUTRO: "Outro" };

export default async function Negociacoes({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  await exigirLojaDeVeiculos();
  const u = await usuarioAtual();
  const [verResumo, analisa] = u ? await Promise.all([pode(u.papel, "listas.resumo"), pode(u.papel, "negociacao.analisar")]) : [false, false];
  const { linhas, resumo } = await listarNegociacoes(sp);
  const { pagina, porPagina, linhas: visiveis } = paginar(linhas, sp, POR_PAGINA);
  const soma = (ls: LinhaNegociacao[]) => brl(ls.reduce((s, l) => s + l.valorProposta, 0));
  const abertas = resumo.rascunho.length + resumo.analise.length + resumo.contraproposta.length + resumo.aprovada.length;
  const p = (n: number) => (abertas ? (n / abertas) * 100 : 0);
  const sit = sp.sit ?? "abertas";
  const cartao = (s: string) => ({ href: urlCom(BASE, sp, { sit: s, p: undefined }), ativo: sit === s });
  const veiculo = sp.veiculo ? linhas.find((l) => l.produtoId === sp.veiculo) : null;

  return (
    <Pagina titulo="Negociações" icone="negociacao" trilha={[{ rotulo: "Veículos", href: "/veiculos" }, { rotulo: "Negociações" }]}>
      {verResumo && (
        <Resumo compacto cartoes={[
          { rotulo: "Em aberto", valor: String(abertas), legenda: soma([...resumo.rascunho, ...resumo.analise, ...resumo.contraproposta, ...resumo.aprovada]), icone: "negociacao", cor: "tinta", href: urlCom(BASE, sp, { sit: undefined, p: undefined }), ativo: sit === "abertas" },
          { rotulo: "Aguardando o gerente", valor: String(resumo.analise.length), legenda: soma(resumo.analise), icone: "hoje", cor: "amarelo", pct: p(resumo.analise.length), ...cartao("analise") },
          { rotulo: "Contraproposta", valor: String(resumo.contraproposta.length), legenda: soma(resumo.contraproposta), icone: "atualizar", cor: "roxo", pct: p(resumo.contraproposta.length), ...cartao("contraproposta") },
          { rotulo: "Aprovadas (falta vender)", valor: String(resumo.aprovada.length), legenda: soma(resumo.aprovada), icone: "confirmado", cor: "verde", pct: p(resumo.aprovada.length), ...cartao("aprovada") },
          { rotulo: "Vendidas", valor: String(resumo.vendida.length), legenda: soma(resumo.vendida), icone: "vendas", cor: "cinza", ...cartao("vendida") },
        ]} />
      )}
      <BarraCadastro base={BASE} params={sp} adicionar={{ href: `${BASE}/adicionar${sp.veiculo ? `?veiculo=${sp.veiculo}` : ""}`, rotulo: "Nova proposta" }} placeholder="Cliente, veículo, placa ou vendedor" avancada={false}
        filtros={<>
          {sp.veiculo && <Link href={urlCom(BASE, sp, { veiculo: undefined, p: undefined })} className="btn-sec"><Icone nome="fechar" size={13} /> {veiculo ? veiculo.veiculo : "Só um veículo"}</Link>}
          <Link href={urlCom(BASE, sp, { sit: sit === "recusada" ? undefined : "recusada", p: undefined })} className={sit === "recusada" ? "btn" : "btn-sec"}>Recusadas ({resumo.recusada.length})</Link>
          <Link href={urlCom(BASE, sp, { sit: sit === "todas" ? undefined : "todas", p: undefined })} className={sit === "todas" ? "btn" : "btn-sec"}>Todas</Link>
        </>} />
      <div className="cartao overflow-x-auto">
        <table className="tabela">
          <thead><tr>
            <th className="w-12">Nº</th><th className="w-24">Data</th><th className="min-w-60">Veículo</th><th className="min-w-40">Cliente e vendedor</th>
            <th className="w-40 text-right">Proposta</th><th className="w-28 text-right">Diferença</th><th className="w-36">Pagamento</th><th className="w-32">Situação</th><th className="w-20 text-right">Ações</th>
          </tr></thead>
          <tbody>
            {visiveis.map((l) => {
              const s = situacaoNegociacao(l.situacao);
              return (
                <tr key={l.id} className={l.situacao === "CANCELADA" ? "text-slate-400" : ""}>
                  <td><Link href={`${BASE}/${l.id}`} className="font-semibold hover:underline">{l.numero}</Link></td>
                  <td>{dataSP(l.data)}</td>
                  <td className="py-1.5">
                    <div className="flex items-center gap-2.5">
                      {l.foto
                        // eslint-disable-next-line @next/next/no-img-element
                        ? <img src={`/api/cadastros/anexo/${l.foto}`} alt="" loading="lazy" className="h-11 w-16 shrink-0 rounded object-cover" />
                        : <div className="flex h-11 w-16 shrink-0 items-center justify-center rounded bg-slate-100 text-slate-300"><Icone nome="veiculo" size={20} /></div>}
                      <div><Link href={`${BASE}/${l.id}`} className="font-semibold hover:underline">{l.veiculo}</Link><div className="font-mono text-[11px] text-slate-500">{placaFmt(l.placa)}</div></div>
                    </div>
                  </td>
                  <td>{l.cliente || "—"}<div className="text-[11px] text-slate-500">{l.vendedor ? `vendedor: ${l.vendedor}` : ""}</div></td>
                  <td className="whitespace-nowrap text-right"><b>{brl(l.valorProposta)}</b>
                    <div className="text-[11px] text-slate-500">tabela {l.tabela === "PARCELADO" ? "parcelado" : "à vista"} {brl(l.valorTabela)}</div>
                    {l.situacao === "CONTRAPROPOSTA" && l.valorContraproposta != null && <div className="text-[11px] text-violet-700">gerente pede {brl(l.valorContraproposta)}</div>}</td>
                  <td className={`whitespace-nowrap text-right ${l.diferenca < 0 ? "text-red-700" : l.diferenca > 0 ? "text-emerald-700" : "text-slate-400"}`}>{l.diferenca === 0 ? "—" : <>{l.diferenca < 0 ? "−" : "+"} {brl(Math.abs(l.diferenca))}<div className="text-[11px]">{((Math.abs(l.diferenca) / l.valorTabela) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%</div></>}</td>
                  <td>
                    <div className="flex flex-wrap gap-1">{TIPOS_PAGAMENTO.filter((t) => l.pagamentos.includes(t.valor)).map((t) => <span key={t.valor} className={`rounded border px-1.5 py-px text-[11px] ${t.valor === "TROCA" ? "border-sky-300 bg-sky-50 text-sky-700" : t.valor === "FINANCIAMENTO" ? "border-violet-300 bg-violet-50 text-violet-700" : "border-slate-300 bg-white text-slate-600"}`}>{CURTO[t.valor]}</span>)}</div>
                    {analisa && l.retorno > 0 && <div className="mt-0.5 whitespace-nowrap text-[11px] text-emerald-700">retorno {brl(l.retorno)}</div>}
                  </td>
                  <td><span className={`inline-block rounded border px-1.5 py-px text-[11px] font-semibold ${s.classe}`}>{s.nome}</span></td>
                  <td><AcoesLinha ver={`${BASE}/${l.id}`} editar={NEGOCIACAO_EDITAVEL.has(l.situacao) ? `${BASE}/${l.id}/editar` : undefined} /></td>
                </tr>
              );
            })}
            {!linhas.length && <tr><td colSpan={9} className="py-10 text-center text-slate-500">Nenhuma proposta {sit === "abertas" ? "em aberto" : "encontrada"}.</td></tr>}
          </tbody>
        </table>
        <Paginacao base={BASE} params={sp} total={linhas.length} pagina={pagina} porPagina={porPagina} />
      </div>
    </Pagina>
  );
}
