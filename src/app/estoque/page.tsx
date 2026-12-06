import Link from "@/components/Link";
import { Pagina } from "@/components/ui/Pagina";
import { consultarEstoque, ehFiltroEstoque } from "@/lib/estoque/consultas";
import { ROTULO_ESTOQUE } from "@/lib/itens/estoqueSituacao";
import { brl, qtd } from "@/lib/ui/format";
import BarraCadastro from "@/components/ui/BarraCadastro";
import { LinkSuspenso, urlCom } from "@/components/ui/BarraLista";
import Paginacao, { lerPagina } from "@/components/ui/Paginacao";
import Resumo from "@/components/ui/Resumo";
import MenuEstoque from "@/components/estoque/MenuEstoque";
import Icone from "@/components/Icone";
import FiltroAtivos from "@/components/ui/FiltroAtivos";
import { situacaoAtivo } from "@/lib/itens/ativos";
import TabelaReservas from "@/components/estoque/TabelaReservas";
import { reservasDoProduto } from "@/lib/estoque/reservas";

export const dynamic = "force-dynamic";
export const metadata = { title: "Estoque" };

type Params = { q?: string; f?: string; p?: string; pp?: string; reservas?: string; ativo?: string };

/** Consulta de estoque (Estoque › Consultar) no layout padrão das listas: cartões de resumo, barra de busca e tabela. */
export default async function EstoquePage({ searchParams }: { searchParams: Promise<Params> }) {
  const sp = await searchParams;
  const base = "/estoque";
  const { pagina, porPagina, skip, take } = lerPagina(sp);
  const filtro = ehFiltroEstoque(sp.f) ? sp.f : undefined;
  const ativo = situacaoAtivo(sp.ativo);
  // página, cartões e total vêm prontos do banco (antes vinham todos os produtos para filtrar e paginar aqui)
  const [{ linhas: pagina_, contagem: n }, daReserva] = await Promise.all([
    consultarEstoque({ termo: sp.q ?? "", ativo, filtro, skip, take }),
    // "Onde está reservado": modal com as vendas/OS que seguram o produto
    sp.reservas ? consultarEstoque({ termo: sp.q ?? "", ativo, ids: [sp.reservas], take: 1 }) : null,
  ]);
  const pct = (x: number) => (n.controladas ? (x / n.controladas) * 100 : 0);
  const linhaRes = daReserva?.linhas[0];
  const docsRes = linhaRes ? await reservasDoProduto(linhaRes.id) : [];
  const fecharRes = urlCom(base, sp, { reservas: undefined });
  const cartao = (f: string) => ({ href: urlCom(base, sp, { f: sp.f === f ? undefined : f, p: undefined }), ativo: sp.f === f });

  return (
    <Pagina titulo="Estoque" icone="estoque" trilha={[{ rotulo: "Estoque", href: base }, { rotulo: "Consultar" }]}>
      <BarraCadastro base={base} params={sp} avancada={false} placeholder="Código, nome ou código de barras"
        filtros={<FiltroAtivos base={base} params={sp} />}
        maisAcoes={<>
          <LinkSuspenso href="/estoque/ajustes" icone="ajustes">Ajustes de estoque</LinkSuspenso>
          <LinkSuspenso href="/estoque/transferencias" icone="transferir">Transferências</LinkSuspenso>
          <LinkSuspenso href="/estoque/inventarios" icone="lista">Inventários</LinkSuspenso>
          <LinkSuspenso href="/estoque/movimentacoes" icone="atualizar">Movimentações</LinkSuspenso>
          <LinkSuspenso href="/estoque/custos" icone="valor">Custos e margens</LinkSuspenso>
          <LinkSuspenso href="/estoque/locais" icone="locais">Locais de estoque</LinkSuspenso>
        </>} />

      <Resumo cartoes={[
        { rotulo: "Produtos", valor: String(n.total), legenda: `${n.controladas} com controle de estoque`, icone: "produtos", cor: "tinta", pct: 100, href: urlCom(base, sp, { f: undefined, p: undefined }), ativo: !sp.f },
        { rotulo: "Em falta", valor: String(n.falta), legenda: "disponível zerado ou negativo", icone: "alerta", cor: "vermelho", pct: pct(n.falta), ...cartao("falta") },
        { rotulo: "Abaixo do mínimo", valor: String(n.abaixo), legenda: "repor em breve", icone: "atrasado", cor: "amarelo", pct: pct(n.abaixo), ...cartao("abaixo") },
        { rotulo: "Com reserva", valor: String(n.reservado), legenda: "separados para OS e vendas", icone: "hoje", cor: "azul", pct: pct(n.reservado), ...cartao("reservado") },
        { rotulo: "Pedidos sem estoque", valor: String(n.pendente), legenda: "reservas aguardando compra", icone: "carrinho", cor: "roxo", pct: pct(n.pendente), ...cartao("pendente") },
      ]} />

      <div className="cartao overflow-x-auto">
        <table className="tabela">
          <thead>
            <tr>
              <th className="w-36">Código</th>
              <th>Produto</th>
              <th>Onde está</th>
              <th className="w-24 text-right">Físico</th>
              <th className="w-24 text-right">Reservado</th>
              <th className="w-28 text-right">Disponível</th>
              <th className="w-36 text-center">Situação</th>
              <th className="w-28 text-right">Preço</th>
              <th className="w-24 text-right">Ações</th>
            </tr>
          </thead>
          <tbody>
            {pagina_.map((l) => {
              const s = ROTULO_ESTOQUE[l.situacao];
              return (
                <tr key={l.id} className={l.ativo ? "" : "text-slate-400"}>
                  <td>{l.codigo}</td>
                  <td>
                    <Link href={`/produtos/${l.id}`} className="hover:underline">{l.nome}</Link>{!l.ativo && <span className="ml-2 text-[11px]">(inativo)</span>}
                    {l.falta > 0 && <span className="etiqueta ml-2 text-red-700">faltam {qtd(l.falta)} p/ pedidos</span>}
                  </td>
                  <td className="text-[12px] text-slate-600">{l.locais ?? "—"}</td>
                  <td className="text-right">{qtd(l.fisico)} <span className="text-[11px] text-slate-500">{l.unidade}</span></td>
                  <td className="text-right text-amber-700">{l.reservado || l.falta ? <Link href={urlCom(base, sp, { reservas: l.id })} scroll={false} className="hover:underline" title="Ver onde está reservado">{qtd(l.reservado)}</Link> : <span className="text-slate-400">—</span>}</td>
                  <td className={`text-right font-semibold ${l.situacao === "SEM_CONTROLE" ? "text-slate-500" : l.disponivel <= 0 ? "text-red-600" : "text-emerald-700"}`}>{qtd(l.disponivel)}{l.nosCarros > 0 && <span className="block text-[11px] font-normal text-slate-500" title="Livre nos carros das equipes (fora do disponível da loja)">+{qtd(l.nosCarros)} nos carros</span>}</td>
                  <td className="text-center"><span className={`pilula ${s.cor}`}>{s.rotulo}</span></td>
                  <td className="text-right">{brl(l.precoVenda)}</td>
                  <td>
                    <div className="flex justify-end gap-1">
                      {(l.reservado > 0 || l.falta > 0) && <Link href={urlCom(base, sp, { reservas: l.id })} scroll={false} className="btn-icone text-amber-700" title="Onde está reservado"><Icone nome="hoje" size={13} /></Link>}
                      <Link href={`/estoque/produto/${l.id}`} className="btn-icone" title="Estoque do produto"><Icone nome="ver" size={13} /></Link>
                      <MenuEstoque id={l.id} />
                    </div>
                  </td>
                </tr>
              );
            })}
            {!pagina_.length && <tr><td colSpan={9} className="py-10 text-center text-slate-500">Nenhum produto encontrado.</td></tr>}
          </tbody>
        </table>
        <Paginacao base={base} params={sp} total={n.filtrados} pagina={pagina} porPagina={porPagina} />
      </div>

      {linhaRes && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-16">
          <Link href={fecharRes} scroll={false} className="absolute inset-0" aria-label="Fechar" />
          <div className="relative w-full max-w-4xl rounded bg-white shadow-xl">
            <div className="flex items-center gap-2 border-b px-4 py-3">
              <Icone nome="hoje" size={16} />
              <h3 className="font-semibold">Onde está reservado · {linhaRes.codigo} {linhaRes.nome}</h3>
              <Link href={fecharRes} scroll={false} className="btn-icone ml-auto" title="Fechar"><Icone nome="fechar" size={14} /></Link>
            </div>
            <div className="px-4 py-2 text-[13px] text-slate-600">
              Físico {qtd(linhaRes.fisico)} · Reservado {qtd(linhaRes.reservado)}{linhaRes.falta > 0 && <> · <span className="text-red-700">em falta {qtd(linhaRes.falta)}</span></>} · Disponível {qtd(linhaRes.disponivel)}
            </div>
            <div className="max-h-[60vh] overflow-auto border-t"><TabelaReservas docs={docsRes} unidade={linhaRes.unidade} /></div>
            <div className="flex justify-end gap-2 border-t px-4 py-3">
              <Link href={`/estoque/produto/${linhaRes.id}`} className="btn-sec">Estoque do produto</Link>
              <Link href={fecharRes} scroll={false} className="btn">Fechar</Link>
            </div>
          </div>
        </div>
      )}
    </Pagina>
  );
}
