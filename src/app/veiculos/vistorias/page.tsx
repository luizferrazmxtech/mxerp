import Link from "@/components/Link";
import { usuarioAtual } from "@/lib/auth/atual";
import { pode } from "@/lib/auth/permissoesAcao";
import { Pagina } from "@/components/ui/Pagina";
import BarraCadastro, { AcoesLinha } from "@/components/ui/BarraCadastro";
import { urlCom } from "@/components/ui/BarraLista";
import Paginacao, { POR_PAGINA, paginar } from "@/components/ui/Paginacao";
import Resumo from "@/components/ui/Resumo";
import { exigirLojaDeVeiculos } from "@/lib/veiculos/guarda";
import { situacaoVistoria } from "@/lib/veiculos/negocio";
import { placaFmt } from "@/lib/veiculos/tipos";
import { listarVistorias, type LinhaVistoria } from "@/lib/veiculos/vistorias";
import { brl, dataSP } from "@/lib/ui/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Vistorias" };

const BASE = "/veiculos/vistorias";
const valor = (n: number | null) => (n == null ? "—" : brl(n));

function Nota({ l }: { l: LinhaVistoria }) {
  if (l.nota == null) return <span className="text-slate-400">—</span>;
  const cor = l.nota >= 8 ? "border-emerald-300 bg-emerald-50 text-emerald-700" : l.nota >= 6 ? "border-amber-300 bg-amber-50 text-amber-700" : "border-red-300 bg-red-50 text-red-700";
  return <span className={`inline-block rounded border px-1.5 py-px text-[12px] font-semibold ${cor}`}>{l.nota.toLocaleString("pt-BR", { minimumFractionDigits: 1 })}</span>;
}

export default async function Vistorias({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  await exigirLojaDeVeiculos();
  const u = await usuarioAtual();
  const verResumo = !!u && (await pode(u.papel, "listas.resumo"));
  const { linhas, resumo } = await listarVistorias(sp);
  const { pagina, porPagina, linhas: visiveis } = paginar(linhas, sp, POR_PAGINA);
  const soma = (ls: LinhaVistoria[]) => ls.reduce((s, l) => s + (l.valorAvaliado ?? 0), 0);
  const sit = sp.sit ?? "ativas";
  const total = resumo.abertas.length + resumo.concluidas.length;
  const pct = (n: number) => (total ? (n / total) * 100 : 0);
  return (
    <Pagina titulo="Vistorias do usado" icone="vistoria" trilha={[{ rotulo: "Veículos", href: "/veiculos" }, { rotulo: "Vistorias" }]}>
      {verResumo && (
        <Resumo compacto cartoes={[
          { rotulo: "Vistorias", valor: String(total), legenda: <>Avaliado {brl(soma([...resumo.abertas, ...resumo.concluidas]))}</>, icone: "vistoria", cor: "tinta", href: urlCom(BASE, sp, { sit: undefined, p: undefined }), ativo: sit === "ativas" },
          { rotulo: "Em avaliação", valor: String(resumo.abertas.length), legenda: "ainda sem conclusão", icone: "hoje", cor: "amarelo", pct: pct(resumo.abertas.length), href: urlCom(BASE, sp, { sit: "ABERTA", p: undefined }), ativo: sit === "ABERTA" },
          { rotulo: "Concluídas", valor: String(resumo.concluidas.length), legenda: brl(soma(resumo.concluidas)), icone: "confirmado", cor: "verde", pct: pct(resumo.concluidas.length), href: urlCom(BASE, sp, { sit: "CONCLUIDA", p: undefined }), ativo: sit === "CONCLUIDA" },
          { rotulo: "Já no estoque", valor: String(resumo.noEstoque.length), legenda: brl(soma(resumo.noEstoque)), icone: "veiculo", cor: "cinza", href: urlCom(BASE, sp, { sit: "estoque", p: undefined }), ativo: sit === "estoque" },
        ]} />
      )}
      <BarraCadastro base={BASE} params={sp} adicionar={{ href: `${BASE}/adicionar`, rotulo: "Nova vistoria" }} placeholder="Placa, modelo ou proprietário" avancada={false} />
      <div className="cartao overflow-x-auto">
        <table className="tabela">
          <thead><tr>
            <th className="w-16">Nº</th><th className="w-24">Data</th><th className="min-w-56">Veículo</th><th className="min-w-36">Proprietário</th><th className="w-16 text-center">Nota</th><th className="w-32">Itens</th>
            <th className="w-28 text-right">Reparos</th><th className="w-28 text-right">FIPE</th><th className="w-28 whitespace-nowrap text-right">Cliente pede</th><th className="w-28 text-right">Avaliado</th><th className="w-32">Situação</th><th className="w-16 text-right">Ações</th>
          </tr></thead>
          <tbody>
            {visiveis.map((l) => {
              const s = situacaoVistoria(l.situacao);
              return (
                <tr key={l.id} className={l.situacao === "CANCELADA" ? "text-slate-400" : ""}>
                  <td><Link href={`${BASE}/${l.id}`} className="font-semibold hover:underline">{l.numero}</Link></td>
                  <td>{dataSP(l.data)}</td>
                  <td><Link href={`${BASE}/${l.id}`} className="font-semibold hover:underline">{l.titulo}</Link>
                    <div className="text-[11px] text-slate-500">{[l.placa && placaFmt(l.placa), l.km != null && `${l.km.toLocaleString("pt-BR")} km`, l.avaliador && `avaliou: ${l.avaliador}`].filter(Boolean).join(" · ")}</div></td>
                  <td>{l.dono || "—"}</td>
                  <td className="text-center"><Nota l={l} /></td>
                  <td className="whitespace-nowrap text-[12px]">{l.problemas > 0 && <div className="text-red-700">{l.problemas} problema{l.problemas > 1 ? "s" : ""}</div>}{l.atencao > 0 && <span className="text-amber-700">{l.atencao} atenção</span>}{!l.problemas && !l.atencao && (l.nota != null ? <span className="text-emerald-700">tudo OK</span> : "—")}</td>
                  <td className="whitespace-nowrap text-right">{l.reparos ? brl(l.reparos) : "—"}</td>
                  <td className="whitespace-nowrap text-right">{valor(l.valorFipe)}</td>
                  <td className="whitespace-nowrap text-right">{valor(l.valorPretendido)}</td>
                  <td className="whitespace-nowrap text-right font-semibold">{valor(l.valorAvaliado)}</td>
                  <td>
                    <span className={`inline-block whitespace-nowrap rounded border px-1.5 py-px text-[11px] font-semibold ${s.classe}`}>{s.nome}</span>
                    {l.produtoId && <Link href={`/produtos/${l.produtoId}`} className="ml-1 text-[11px] text-marca hover:underline">no estoque</Link>}
                    {l.propostas.map((n) => <Link key={n.id} href={`/veiculos/negociacoes/${n.id}`} className="block text-[11px] text-sky-700 hover:underline">proposta nº {n.numero}</Link>)}
                  </td>
                  <td><AcoesLinha editar={`${BASE}/${l.id}`} /></td>
                </tr>
              );
            })}
            {!linhas.length && <tr><td colSpan={12} className="py-10 text-center text-slate-500">Nenhuma vistoria encontrada.</td></tr>}
          </tbody>
        </table>
        <Paginacao base={BASE} params={sp} total={linhas.length} pagina={pagina} porPagina={porPagina} />
      </div>
    </Pagina>
  );
}
