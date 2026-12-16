import { notFound } from "next/navigation";
import Link from "@/components/Link";
import { prisma } from "@/lib/db";
import { usuarioAtual } from "@/lib/auth/atual";
import { pode } from "@/lib/auth/permissoesAcao";
import Icone from "@/components/Icone";
import { Pagina, Bloco } from "@/components/ui/Pagina";
import BotaoAcao from "@/components/ui/BotaoAcao";
import AnaliseNegociacao from "@/components/veiculos/AnaliseNegociacao";
import { cancelarNegociacaoAcao } from "@/lib/veiculos/acoes";
import { exigirLojaDeVeiculos } from "@/lib/veiculos/guarda";
import { NEGOCIACAO_EDITAVEL, PAGAMENTOS_A_VISTA, lerItensVistoria, nomePagamento, resumoVistoria, situacaoNegociacao } from "@/lib/veiculos/negocio";
import { marcarVendidas, negociacaoCompleta } from "@/lib/veiculos/negociacoes";
import { nomeCambio, nomeCombustivel, placaFmt } from "@/lib/veiculos/tipos";
import { tituloVistoria } from "@/lib/veiculos/vistorias";
import { brl, dataSP, docFmt, horaSP } from "@/lib/ui/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Proposta" };

const n2 = (v: unknown) => Number(v ?? 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (parte: number, todo: number) => (todo ? `${((parte / todo) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%` : "—");

function Numero({ rotulo, valor, sub, cor = "" }: { rotulo: string; valor: string; sub?: React.ReactNode; cor?: string }) {
  return <div><div className="text-[12px] text-slate-500">{rotulo}</div><div className={`text-[18px] font-semibold ${cor}`}>{valor}</div>{sub && <div className="text-[11px] text-slate-500">{sub}</div>}</div>;
}

export default async function Proposta({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await exigirLojaDeVeiculos();
  await marcarVendidas();
  const n = await negociacaoCompleta(id);
  if (!n) notFound();
  const u = await usuarioAtual();
  const analisa = !!u && (await pode(u.papel, "negociacao.analisar"));
  const [foto, outras, venda] = await Promise.all([
    prisma.anexo.findFirst({ where: { entidade: "FOTO_PRODUTO", entidadeId: n.produtoId }, orderBy: [{ ordem: "asc" }, { createdAt: "asc" }], select: { id: true } }),
    prisma.negociacao.findMany({ where: { produtoId: n.produtoId, situacao: { not: "CANCELADA" } }, orderBy: { valorProposta: "desc" }, select: { id: true, numero: true, situacao: true, valorProposta: true, data: true, vendedorNome: true, interessado: true, cliente: { select: { nome: true } } } }),
    n.vendaRef ? prisma.venda.findUnique({ where: { id: n.vendaRef }, select: { id: true, numero: true } }) : null,
  ]);
  // usado na troca: as contas a pagar ao cliente que a venda lançou e compensou
  const contasTroca = venda ? await prisma.lancamento.findMany({ where: { tipo: "PAGAR", compensado: true, permutaDe: { is: { origemTipo: "VENDA", origemId: venda.id } } }, select: { id: true, descricao: true } }) : [];
  const sit = situacaoNegociacao(n.situacao);
  const v = n.produto.veiculo;
  const proposta = Number(n.valorProposta), tabela = Number(n.valorTabela), dif = proposta - tabela;
  const custo = Number(n.produto.custo) + Number(n.produto.despesasAcessorias) + Number(n.produto.outrasDespesas);
  const soma = n.pagamentos.reduce((s, p) => s + Number(p.valor), 0);
  const retorno = n.pagamentos.reduce((s, p) => s + Number(p.valorRetorno ?? 0), 0);
  const financiado = n.pagamentos.filter((p) => p.tipo === "FINANCIAMENTO").reduce((s, p) => s + Number(p.valor), 0);
  const troca = n.pagamentos.filter((p) => p.tipo === "TROCA").reduce((s, p) => s + Number(p.valor), 0);
  // usado aceito acima do valor avaliado na vistoria é desconto disfarçado
  const acimaDoAvaliado = n.pagamentos.filter((p) => p.tipo === "TROCA" && p.vistoria?.valorAvaliado != null).reduce((s, p) => s + Math.max(0, Number(p.valor) - Number(p.vistoria!.valorAvaliado)), 0);
  const aVista = n.pagamentos.filter((p) => PAGAMENTOS_A_VISTA.has(p.tipo)).reduce((s, p) => s + Number(p.valor), 0);
  const outros = soma - aVista - financiado - troca;
  const margem = proposta - custo, resultado = margem + retorno - acimaDoAvaliado;
  const dias = Math.max(0, Math.floor((Date.now() - (v?.dataEntrada ?? n.produto.createdAt).getTime()) / 86_400_000));
  const editavel = NEGOCIACAO_EDITAVEL.has(n.situacao);
  const emAnalise = n.situacao === "ANALISE" || n.situacao === "CONTRAPROPOSTA";

  return (
    <Pagina titulo={`Proposta nº ${n.numero}`} icone="negociacao" voltar="/veiculos/negociacoes"
      trilha={[{ rotulo: "Veículos", href: "/veiculos" }, { rotulo: "Negociações", href: "/veiculos/negociacoes" }, { rotulo: `Nº ${n.numero}` }]}
      acoes={<span className={`rounded border px-2 py-0.5 text-[12px] font-semibold ${sit.classe}`}>{sit.nome}</span>}>
      <div className="no-print mb-3 flex flex-wrap items-center gap-2">
        <span className="text-[13px] text-slate-600">Aberta em {dataSP(n.data)} por {n.vendedorNome ?? "—"}{n.validade && <> · válida até {dataSP(n.validade)}</>}</span>
        <div className="ml-auto flex flex-wrap gap-2">
          {editavel && <Link href={`/veiculos/negociacoes/${n.id}/editar`} className="btn-sec"><Icone nome="editar" size={14} /> {n.situacao === "CONTRAPROPOSTA" ? "Ajustar e reenviar" : "Editar proposta"}</Link>}
          {n.situacao === "APROVADA" && <Link href={`/vendas/adicionar?negociacao=${n.id}`} className="btn"><Icone nome="vendas" size={14} /> Gerar venda</Link>}
          {venda && <Link href={`/vendas/${venda.id}`} className="btn-sec"><Icone nome="vendas" size={14} /> Venda nº {venda.numero}</Link>}
          {!["VENDIDA", "CANCELADA"].includes(n.situacao) && <BotaoAcao acao={cancelarNegociacaoAcao.bind(null, n.id)} confirmar={`Cancelar a proposta nº ${n.numero}?`} icone="fechar" className="btn-sec text-red-600">Cancelar proposta</BotaoAcao>}
        </div>
      </div>

      {n.situacao === "CONTRAPROPOSTA" && (
        <div className="mb-3 rounded border border-violet-300 bg-violet-50 px-4 py-3 text-[13px] text-violet-900">
          <b>Contraproposta do gerente: {brl(Number(n.valorContraproposta))} pelo veículo.</b> {n.parecer}
          <div className="text-[12px]">{n.analisadoPorNome} em {dataSP(n.analisadoEm)} {horaSP(n.analisadoEm)}. Combine com o cliente, ajuste a proposta e envie de novo para análise.</div>
        </div>
      )}
      {(n.situacao === "APROVADA" || n.situacao === "RECUSADA" || n.situacao === "VENDIDA") && n.analisadoEm && (
        <div className={`mb-3 rounded border px-4 py-3 text-[13px] ${n.situacao === "RECUSADA" ? "border-red-300 bg-red-50 text-red-900" : "border-emerald-300 bg-emerald-50 text-emerald-900"}`}>
          <b>{n.situacao === "RECUSADA" ? "Recusada" : "Aprovada"} por {n.analisadoPorNome}</b> em {dataSP(n.analisadoEm)} {horaSP(n.analisadoEm)}.{n.parecer && <> {n.parecer}</>}
        </div>
      )}

      <div className="grid gap-3 lg:grid-cols-[300px_1fr]">
        <aside>
          <div className="cartao overflow-hidden">
            <Link href={`/produtos/${n.produto.id}`} className="block">
              {foto
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={`/api/cadastros/anexo/${foto.id}`} alt={n.produto.nome} className="aspect-[4/3] w-full object-cover" />
                : <div className="flex aspect-[4/3] w-full items-center justify-center bg-slate-100 text-slate-300"><Icone nome="veiculo" size={48} /></div>}
            </Link>
            <div className="p-3 text-[13px]">
              <Link href={`/produtos/${n.produto.id}`} className="text-[15px] font-semibold hover:underline">{v ? tituloVistoria(v) : n.produto.nome}</Link>
              {v && <dl className="mt-2 space-y-0.5 text-slate-600">
                <div><b>Placa:</b> {placaFmt(v.placa) || "—"}</div>
                <div><b>Ano:</b> {[v.anoFabricacao, v.anoModelo].filter(Boolean).join("/") || "—"} · <b>Km:</b> {v.km != null ? v.km.toLocaleString("pt-BR") : "—"}</div>
                <div>{[nomeCombustivel(v.combustivel), nomeCambio(v.cambio), v.cor].filter(Boolean).join(" · ")}</div>
                <div><b>No pátio há</b> {dias} dias{v.valorFipe ? <> · FIPE {brl(v.valorFipe)}</> : null}</div>
              </dl>}
            </div>
          </div>
          <div className="cartao mt-3 p-3 text-[13px]">
            <div className="mb-1 flex items-center gap-1.5 font-semibold"><Icone nome="pessoa" size={14} /> Cliente</div>
            {n.cliente
              ? <><Link href={`/clientes/${n.cliente.id}`} className="text-marca hover:underline">{n.cliente.nome}</Link><div className="text-slate-600">{[docFmt(n.cliente.documento), n.cliente.celular ?? n.cliente.telefone].filter(Boolean).join(" · ")}</div></>
              : <><div>{n.interessado ?? "—"}</div><div className="text-slate-600">{n.telefone}</div><div className="mt-1 text-[11px] text-amber-700">Sem cadastro: cadastre o cliente antes de gerar a venda.</div></>}
            <div className="mt-2 border-t pt-2"><b>Vendedor:</b> {n.vendedorNome ?? "—"}</div>
            {n.observacoes && <div className="mt-2 whitespace-pre-wrap border-t pt-2 text-slate-700"><b>Observações:</b> {n.observacoes}</div>}
          </div>
          {outras.length > 1 && (
            <div className="cartao mt-3 p-3 text-[13px]">
              <div className="mb-1 font-semibold">Propostas deste veículo ({outras.length})</div>
              {outras.map((o) => (
                <Link key={o.id} href={`/veiculos/negociacoes/${o.id}`} className={`flex items-center gap-2 rounded px-1.5 py-1 hover:bg-slate-50 ${o.id === n.id ? "bg-slate-100 font-semibold" : ""}`}>
                  <span className="w-8 text-slate-500">nº {o.numero}</span>
                  <span className="flex-1 truncate">{o.cliente?.nome ?? o.interessado ?? "—"}</span>
                  <span>{brl(o.valorProposta)}</span>
                  <span className={`rounded border px-1 text-[10px] ${situacaoNegociacao(o.situacao).classe}`}>{situacaoNegociacao(o.situacao).nome}</span>
                </Link>
              ))}
            </div>
          )}
        </aside>

        <section>
          <div className="cartao mb-3 grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-4">
            <Numero rotulo={`Tabela ${n.tabela === "PARCELADO" ? "parcelado" : "à vista"}`} valor={brl(tabela)} />
            <Numero rotulo="Proposta do cliente" valor={brl(proposta)} cor="text-tinta" />
            <Numero rotulo="Diferença para a tabela" valor={dif === 0 ? "sem desconto" : `${dif < 0 ? "−" : "+"} ${brl(Math.abs(dif))}`} sub={dif !== 0 && pct(Math.abs(dif), tabela)} cor={dif < 0 ? "text-red-700" : "text-emerald-700"} />
            <Numero rotulo="Pagamentos" valor={brl(soma)} sub={Math.abs(soma - proposta) < 0.01 ? "fecha com a proposta" : <span className="text-red-700">{soma < proposta ? "faltam" : "sobram"} {brl(Math.abs(soma - proposta))}</span>} />
          </div>

          <Bloco icone="dinheiro" titulo={<>Como o cliente <b>paga</b></>} corpo="p-0">
            <table className="tabela">
              <thead><tr><th className="w-48">Forma</th><th>Detalhes</th><th className="w-36 text-right">Valor</th></tr></thead>
              <tbody>
                {n.pagamentos.map((p) => {
                  const vis = p.vistoria, rv = vis ? resumoVistoria(lerItensVistoria(vis.itens)) : null;
                  return (
                    <tr key={p.id}>
                      <td className="font-semibold">{nomePagamento(p.tipo)}{p.tipo === "CARTAO_CREDITO" && p.vezes ? ` ${p.vezes}x` : ""}</td>
                      <td className="text-[13px]">
                        {p.tipo === "TROCA" && vis && <>
                          <Link href={`/veiculos/vistorias/${vis.id}`} className="font-semibold text-marca hover:underline">{tituloVistoria(vis)}</Link> {vis.placa && <span className="font-mono">{placaFmt(vis.placa)}</span>} {vis.km != null && <>· {vis.km.toLocaleString("pt-BR")} km</>}
                          <div className="text-[12px] text-slate-600">
                            Vistoria nº {vis.numero}{rv?.nota != null && <> · nota {rv.nota.toLocaleString("pt-BR", { minimumFractionDigits: 1 })}</>}{rv && rv.PROBLEMA > 0 && <span className="text-red-700"> · {rv.PROBLEMA} problema{rv.PROBLEMA > 1 ? "s" : ""}</span>}
                            {rv && rv.reparos > 0 && <> · reparos {brl(rv.reparos)}</>}{vis.valorFipe && <> · FIPE {brl(vis.valorFipe)}</>} · avaliado {vis.valorAvaliado ? brl(vis.valorAvaliado) : "sem valor"}
                            {vis.situacao !== "CONCLUIDA" && <span className="text-amber-700"> · vistoria não concluída</span>}
                          </div>
                          {vis.valorAvaliado != null && Number(p.valor) > Number(vis.valorAvaliado) && <div className="text-[12px] text-red-700">Entra {brl(Number(p.valor) - Number(vis.valorAvaliado))} acima do avaliado.</div>}
                          {venda && (
                            <div className="text-[12px]">
                              {contasTroca.find((c) => c.descricao.includes(`(vistoria nº ${vis.numero})`))
                                ? <Link href={`/financeiro/lancamentos/${contasTroca.find((c) => c.descricao.includes(`(vistoria nº ${vis.numero})`))!.id}`} className="text-violet-700 hover:underline">Conta a pagar ao cliente compensada com a venda</Link>
                                : <span className="text-slate-500">Conta a pagar ainda não lançada (a venda precisa gerar o financeiro com a forma Troca / Permuta)</span>}
                              {" · "}
                              {vis.produtoId
                                ? <Link href={`/produtos/${vis.produtoId}`} className="text-emerald-700 hover:underline">já está no estoque</Link>
                                : <Link href={`/veiculos/adicionar?vistoria=${vis.id}`} className="font-semibold text-amber-700 hover:underline">dar entrada no estoque</Link>}
                            </div>
                          )}
                        </>}
                        {p.tipo === "FINANCIAMENTO" && <>
                          <b>{p.financeira?.nome ?? "Financeira"}</b> · retorno {p.retorno} ({n2(p.retornoPerc)}%) · {p.prazo} meses
                          <div className="text-[12px] text-slate-600">
                            {p.parcela != null ? <>Cliente paga {p.prazo}x de {brl(p.parcela)} (coeficiente {Number(p.coeficiente).toLocaleString("pt-BR", { maximumFractionDigits: 8 })})</> : <span className="text-amber-700">sem coeficiente: parcela não calculada</span>}
                            {" · "}retorno da loja <b className="text-emerald-700">{brl(p.valorRetorno ?? 0)}</b>
                          </div>
                        </>}
                        {p.observacao}
                      </td>
                      <td className="text-right font-semibold">{brl(p.valor)}</td>
                    </tr>
                  );
                })}
                {!n.pagamentos.length && <tr><td colSpan={3} className="py-6 text-center text-slate-500">Nenhuma forma de pagamento informada.</td></tr>}
              </tbody>
              {n.pagamentos.length > 0 && <tfoot><tr><td colSpan={2} className="text-right">Total</td><td className="text-right font-semibold">{brl(soma)}</td></tr></tfoot>}
            </table>
          </Bloco>

          {analisa && (
            <Bloco icone="grafico" titulo={<><b>Análise</b> do gerente</>} subtitulo="Custo, margem e o que entra para a loja. Só quem tem a permissão de analisar propostas vê este quadro.">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <Numero rotulo="Custo do veículo" valor={brl(custo)} sub={`${dias} dias no pátio`} />
                <Numero rotulo="Margem na proposta" valor={brl(margem)} sub={`${pct(margem, proposta)} do valor proposto`} cor={margem < 0 ? "text-red-700" : ""} />
                <Numero rotulo="Retorno da financeira" valor={brl(retorno)} sub={financiado ? `sobre ${brl(financiado)} financiados` : "sem financiamento"} cor={retorno ? "text-emerald-700" : ""} />
                <Numero rotulo="Resultado estimado" valor={brl(resultado)} sub={acimaDoAvaliado ? <span className="text-red-700">já tirando {brl(acimaDoAvaliado)} do usado acima do avaliado</span> : "margem + retorno"} cor={resultado < 0 ? "text-red-700" : "text-emerald-700"} />
              </div>
              <div className="mt-4 grid gap-4 border-t pt-3 sm:grid-cols-2 lg:grid-cols-4">
                <Numero rotulo="Entra à vista" valor={brl(aVista)} sub="dinheiro, Pix, transferência e débito" />
                <Numero rotulo="Entra da financeira" valor={brl(financiado + retorno)} sub="valor financiado + retorno" />
                <Numero rotulo="Usado que entra no estoque" valor={brl(troca)} sub={troca ? "vira veículo para revenda" : "sem troca"} />
                <Numero rotulo="Cartão de crédito e outros" valor={brl(outros)} sub="confira as taxas do cartão" />
              </div>
              {emAnalise ? (
                <div className="mt-4 border-t pt-3">
                  <AnaliseNegociacao id={n.id} valorProposta={n2(proposta)} parecer={n.situacao === "CONTRAPROPOSTA" ? n.parecer ?? "" : ""} valorContraproposta={n.valorContraproposta ? n2(n.valorContraproposta) : ""} />
                </div>
              ) : n.situacao === "RASCUNHO" && <p className="mt-4 border-t pt-3 text-[13px] text-slate-500">Rascunho do vendedor: ainda não foi enviada para análise.</p>}
            </Bloco>
          )}
          {!analisa && emAnalise && <p className="cartao p-4 text-[13px] text-slate-600"><Icone nome="hoje" size={14} className="mr-1 inline" /> Aguardando a análise do gerente.</p>}
        </section>
      </div>
    </Pagina>
  );
}
