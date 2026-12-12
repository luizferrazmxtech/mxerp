import Link from "@/components/Link";
import { exigirArea } from "@/lib/auth/atual";
import { prisma } from "@/lib/db";
import {
  atualizarAtendimentoAcao, devolverReclamacaoAcao, dispensarReclamacaoAcao, enviarMensagemAcao, responderPerguntaAcao,
} from "@/lib/marketplaces/acoes";
import { conversaML, motivoReclamacao, previaDevolucao, reembolsoConfirmado, type Conversa, type PreviaDevolucao } from "@/lib/marketplaces/atendimentoML";
import { lojaDoML } from "@/lib/marketplaces/lojaML";
import { CANAL_ML } from "@/lib/marketplaces/tipos";
import { brl, data, dataHora } from "@/lib/ui/format";
import { Pagina, Pilula } from "@/components/ui/Pagina";
import Resumo, { type Cartao } from "@/components/ui/Resumo";
import BotaoForm from "@/components/marketplaces/BotaoForm";
import OutraEmpresaML from "@/components/marketplaces/OutraEmpresaML";
import SeloML from "@/components/marketplaces/SeloML";

export const dynamic = "force-dynamic";
export const metadata = { title: "Atendimento do Mercado Livre" };

const ACOES: Record<string, { rotulo: string; cor: string }> = {
  PENDENTE: { rotulo: "A tratar", cor: "border-amber-300 bg-amber-50 text-amber-800" },
  DEVOLVIDA: { rotulo: "Devolução lançada", cor: "border-emerald-300 bg-emerald-50 text-emerald-700" },
  CANCELADA: { rotulo: "Venda cancelada", cor: "border-emerald-300 bg-emerald-50 text-emerald-700" },
  DISPENSADA: { rotulo: "Sem devolução", cor: "border-slate-300 bg-slate-50 text-slate-600" },
};

export default async function AtendimentoML({ searchParams }: { searchParams: Promise<{ aba?: string; pedido?: string; reclamacao?: string; todas?: string }> }) {
  await exigirArea("/marketplaces/atendimento");
  const sp = await searchParams;
  const { r, liberado, empresaML } = await lojaDoML();
  const trilha = [{ rotulo: "Vendas", href: "/vendas" }, { rotulo: "Marketplaces", href: "/marketplaces" }, { rotulo: "Atendimento" }];
  if (!liberado) return <Pagina titulo="Atendimento do Mercado Livre" icone="atendimento" trilha={trilha}><OutraEmpresaML empresa={empresaML} /></Pagina>;
  const aba = ["mensagens", "reclamacoes"].includes(sp.aba ?? "") ? sp.aba! : "perguntas";
  const todas = sp.todas === "1";

  const [nPerguntas, nMensagens, nReclamacoes, nDevolver] = await Promise.all([
    prisma.perguntaMarketplace.count({ where: { canal: CANAL_ML, status: "UNANSWERED" } }),
    prisma.pedidoMarketplace.count({ where: { canal: CANAL_ML, mensagensNaoLidas: { gt: 0 } } }),
    prisma.reclamacaoMarketplace.count({ where: { canal: CANAL_ML, status: "opened" } }),
    prisma.reclamacaoMarketplace.count({ where: { canal: CANAL_ML, status: "closed", beneficiado: { contains: "complainant" }, acao: "PENDENTE" } }),
  ]);
  const cartoes: Cartao[] = [
    { rotulo: "Perguntas sem resposta", valor: String(nPerguntas), legenda: "responder rápido ajuda a vender e conta na reputação", icone: "atendimento", cor: nPerguntas ? "amarelo" : "verde", href: "/marketplaces/atendimento", ativo: aba === "perguntas" },
    { rotulo: "Mensagens não lidas", valor: String(nMensagens), legenda: "pedido(s) com mensagem do comprador", icone: "whatsapp", cor: nMensagens ? "amarelo" : "verde", href: "/marketplaces/atendimento?aba=mensagens", ativo: aba === "mensagens" },
    { rotulo: "Reclamações abertas", valor: String(nReclamacoes), legenda: "responda no Mercado Livre dentro do prazo", icone: "alerta", cor: nReclamacoes ? "vermelho" : "verde", href: "/marketplaces/atendimento?aba=reclamacoes", ativo: aba === "reclamacoes" },
    { rotulo: "Devoluções para confirmar", valor: String(nDevolver), legenda: "reembolso decidido: confirme a devolução da venda", icone: "atualizar", cor: nDevolver ? "vermelho" : "cinza", href: "/marketplaces/atendimento?aba=reclamacoes", ativo: false },
  ];
  const link = (a: string, rot: string) => <Link href={`/marketplaces/atendimento${a === "perguntas" ? "" : `?aba=${a}`}`} className={`aba ${aba === a ? "aba-ativa" : ""}`}>{rot}</Link>;

  // ---- dados de cada aba
  const perguntas = aba === "perguntas" ? await prisma.perguntaMarketplace.findMany({ where: { canal: CANAL_ML, ...(todas ? {} : { status: "UNANSWERED" }) }, orderBy: { dataPergunta: todas ? "desc" : "asc" }, take: 100 }) : [];
  const anuncios = new Map((await prisma.anuncioMarketplace.findMany({ where: { canal: CANAL_ML, anuncioId: { in: perguntas.map((p) => p.anuncioId) } }, select: { anuncioId: true, titulo: true, permalink: true, preco: true, estoqueCanal: true } })).map((a) => [a.anuncioId, a]));

  const pedidos = aba === "mensagens" ? await prisma.pedidoMarketplace.findMany({
    where: { canal: CANAL_ML, etapa: { notIn: ["IGNORADO", "AGUARDANDO_PAGAMENTO"] }, ...(todas ? {} : { OR: [{ mensagensNaoLidas: { gt: 0 } }, { dataPedido: { gte: new Date(Date.now() - 15 * 86400_000) } }] }) },
    orderBy: [{ mensagensNaoLidas: "desc" }, { dataPedido: "desc" }], take: 60,
  }) : [];
  const aberto = aba === "mensagens" && sp.pedido ? await prisma.pedidoMarketplace.findUnique({ where: { id: sp.pedido } }) : null;
  let conversa: Conversa | null = null, erroConversa = "";
  if (aberto) { try { conversa = await conversaML(aberto.id); } catch (e) { erroConversa = e instanceof Error ? e.message : String(e); } }

  const reclamacoes = aba === "reclamacoes" ? await prisma.reclamacaoMarketplace.findMany({
    where: { canal: CANAL_ML, ...(todas ? {} : { OR: [{ status: "opened" }, { acao: "PENDENTE", beneficiado: { contains: "complainant" } }, { atualizadaEm: { gte: new Date(Date.now() - 30 * 86400_000) } }] }) },
    orderBy: [{ status: "desc" }, { atualizadaEm: "desc" }], take: 100,
  }) : [];
  const pedidosRec = new Map((await prisma.pedidoMarketplace.findMany({ where: { canal: CANAL_ML, externoId: { in: reclamacoes.map((c) => c.pedidoExterno).filter((x): x is string => !!x) } }, select: { externoId: true, vendaId: true, compradorNome: true, total: true } })).map((p) => [p.externoId, p]));
  const vendasRec = new Map((await prisma.venda.findMany({ where: { id: { in: [...pedidosRec.values()].map((p) => p.vendaId).filter((x): x is string => !!x) } }, select: { id: true, numero: true } })).map((v) => [v.id, v.numero]));
  let previa: PreviaDevolucao | null = null;
  if (aba === "reclamacoes" && sp.reclamacao) previa = await previaDevolucao(sp.reclamacao).catch(() => null);

  return (
    <Pagina titulo="Atendimento do Mercado Livre" icone="atendimento" trilha={trilha}>
      {!r?.refreshTokenCifrado && <p className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">O Mercado Livre ainda não está conectado. Configure em <Link href="/marketplaces/mercado-livre" className="underline">Marketplaces › Mercado Livre</Link>.</p>}
      <Resumo cartoes={cartoes} />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <nav className="flex gap-1">{link("perguntas", `Perguntas (${nPerguntas})`)}{link("mensagens", `Mensagens pós-venda (${nMensagens})`)}{link("reclamacoes", `Reclamações e devoluções (${nReclamacoes + nDevolver})`)}</nav>
        <Link href={`/marketplaces/atendimento?${new URLSearchParams({ ...(aba === "perguntas" ? {} : { aba }), ...(todas ? {} : { todas: "1" }) })}`} className="text-[13px] text-marca underline">{todas ? "Só o que está pendente" : "Mostrar todas"}</Link>
        {r?.refreshTokenCifrado && <span className="ml-auto flex items-center gap-3 text-[12px] text-slate-500">Atualizado: {r.ultimoAtendimentoEm ? dataHora(r.ultimoAtendimentoEm) : "nunca"} <BotaoForm acao={atualizarAtendimentoAcao} rotulo="Atualizar agora" secundario /></span>}
      </div>

      {aba === "perguntas" && (
        <div className="space-y-3">
          {perguntas.map((p) => {
            const a = anuncios.get(p.anuncioId);
            return (
              <div key={p.id} className="cartao p-4 text-[13px]">
                <div className="mb-1 flex flex-wrap items-center gap-2 text-[12px] text-slate-500">
                  {a?.permalink ? <a href={a.permalink} target="_blank" rel="noreferrer" className="font-semibold text-marca hover:underline">{a.titulo}</a> : <b className="text-slate-700">{a?.titulo ?? p.anuncioId}</b>}
                  {a?.preco != null && <span>· {brl(a.preco)}</span>}{a?.estoqueCanal != null && <span>· {a.estoqueCanal} em estoque</span>}
                  <span className="ml-auto">{dataHora(p.dataPergunta)}</span>
                </div>
                <p className="text-[14px]">{p.texto || <i className="text-slate-400">pergunta removida pelo Mercado Livre</i>}</p>
                {p.status === "UNANSWERED" ? (
                  <BotaoForm acao={responderPerguntaAcao} campos={{ id: p.id }} rotulo="Responder" className="mt-2 flex flex-wrap items-end gap-2">
                    <textarea name="texto" rows={2} required maxLength={2000} placeholder="Sua resposta aparece no anúncio para todos os compradores" className="campo min-w-72 flex-1" />
                  </BotaoForm>
                ) : (
                  <p className="mt-2 rounded bg-slate-50 px-3 py-2 text-slate-700">{p.resposta ? <><b>Resposta:</b> {p.resposta}</> : <i>Encerrada sem resposta</i>}{p.respondidaEm && <span className="ml-2 text-[11px] text-slate-500">{dataHora(p.respondidaEm)}{p.respondidaPor ? ` · ${p.respondidaPor}` : " · respondida no Mercado Livre"}</span>}</p>
                )}
              </div>
            );
          })}
          {!perguntas.length && <div className="cartao py-10 text-center text-[13px] text-slate-500">{todas ? "Nenhuma pergunta ainda." : "Nenhuma pergunta esperando resposta."}</div>}
        </div>
      )}

      {aba === "mensagens" && (
        <div className="grid gap-4 lg:grid-cols-[380px_1fr]">
          <div className="cartao max-h-[70vh] overflow-y-auto">
            {pedidos.map((p) => (
              <Link key={p.id} href={`/marketplaces/atendimento?aba=mensagens&pedido=${p.id}${todas ? "&todas=1" : ""}`} className={`block border-b px-3 py-2 text-[13px] hover:bg-slate-50 ${aberto?.id === p.id ? "bg-slate-100" : ""}`}>
                <div className="flex items-center gap-2"><b>{p.compradorNome ?? p.compradorApelido ?? "Comprador"}</b>{p.mensagensNaoLidas > 0 && <span className="rounded-full bg-red-600 px-1.5 text-[11px] font-semibold text-white">{p.mensagensNaoLidas}</span>}<span className="ml-auto text-[11px] text-slate-500">{data(p.dataPedido)}</span></div>
                <div className="truncate text-[12px] text-slate-500">Pedido {p.externoId} · {((p.dados as { order_items?: { item: { title: string } }[] }).order_items ?? []).map((i) => i.item.title).join(", ")}</div>
              </Link>
            ))}
            {!pedidos.length && <p className="px-3 py-8 text-center text-[13px] text-slate-500">Nenhum pedido com mensagem nos últimos 15 dias.</p>}
          </div>
          <div className="cartao p-4">
            {!aberto ? <p className="py-10 text-center text-[13px] text-slate-500">Escolha um pedido ao lado para ver a conversa.</p> : (
              <>
                <div className="mb-3 flex flex-wrap items-center gap-2 border-b pb-2 text-[13px]">
                  <SeloML pedido={aberto.externoId} link /> <b>Pedido {aberto.externoId}</b> · {aberto.compradorNome ?? aberto.compradorApelido} · {brl(aberto.total)}
                  {aberto.vendaId && <Link href={`/vendas/${aberto.vendaId}`} className="ml-auto text-marca underline">Ver a venda</Link>}
                </div>
                {erroConversa && <p className="text-[13px] text-red-700">{erroConversa}</p>}
                <div className="max-h-[48vh] space-y-2 overflow-y-auto">
                  {conversa?.mensagens.map((m) => (
                    <div key={m.id} className={`flex ${m.minha ? "justify-end" : ""}`}>
                      <div className={`max-w-[75%] whitespace-pre-wrap rounded-lg px-3 py-2 text-[13px] ${m.minha ? "bg-emerald-50 text-emerald-950" : "bg-slate-100"}`}>{m.texto}<div className="mt-1 text-right text-[10px] text-slate-500">{m.quando ? dataHora(m.quando) : ""}</div></div>
                    </div>
                  ))}
                  {conversa && !conversa.mensagens.length && <p className="py-6 text-center text-[13px] text-slate-500">Nenhuma mensagem neste pedido ainda.</p>}
                </div>
                {conversa?.bloqueada ? <p className="mt-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-900">Não dá para escrever nesta conversa: {conversa.bloqueada}.</p> : conversa && (
                  <BotaoForm acao={enviarMensagemAcao} campos={{ pedidoId: aberto.id }} rotulo="Enviar" className="mt-3 flex flex-wrap items-end gap-2">
                    <textarea name="texto" rows={2} required maxLength={350} placeholder="Mensagem ao comprador (até 350 caracteres)" className="campo min-w-72 flex-1" />
                  </BotaoForm>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {aba === "reclamacoes" && (
        <>
          {previa && sp.reclamacao && (
            <div className="cartao mb-3 border-red-200 p-4 text-[13px]">
              <b className="text-[14px]">Confirmar a devolução da venda{previa.vendaNumero ? ` nº ${previa.vendaNumero}` : ""}</b>
              {!previa.pode ? <p className="mt-2 text-amber-800">{previa.motivo}</p> : (
                <>
                  <p className="mt-1 text-slate-600">Pedido {previa.pedido} · {previa.itens.map((i) => `${i.quantidade}× ${i.nome}`).join(", ")} · {brl(previa.total)}</p>
                  <p className="mt-2 font-semibold">O que vai acontecer:</p>
                  <ol className="ml-5 list-decimal space-y-0.5">{previa.passos.map((x, i) => <li key={i}>{x}</li>)}</ol>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <BotaoForm acao={devolverReclamacaoAcao} campos={{ id: sp.reclamacao }} rotulo={previa.modo === "CANCELAR" ? "Confirmar e cancelar a venda" : "Confirmar devolução e estorno"} perigo confirmar="Confirma? Isso mexe no estoque e no financeiro da venda." />
                    <Link href="/marketplaces/atendimento?aba=reclamacoes" className="btn-sec h-8 text-[12px]">Voltar sem fazer nada</Link>
                  </div>
                </>
              )}
            </div>
          )}
          <div className="cartao overflow-x-auto">
            <table className="tabela">
              <thead><tr><th>Reclamação</th><th>Pedido / venda</th><th>Motivo</th><th>Situação no Mercado Livre</th><th>No MXERP</th><th className="min-w-72">O que fazer</th></tr></thead>
              <tbody>
                {reclamacoes.map((c) => {
                  const p = c.pedidoExterno ? pedidosRec.get(c.pedidoExterno) : null;
                  const ac = ACOES[c.acao] ?? ACOES.PENDENTE;
                  const reembolso = reembolsoConfirmado(c);
                  return (
                    <tr key={c.id}>
                      <td><a href={`https://www.mercadolivre.com.br/vendas/novo/reclamacoes/${c.externoId}`} target="_blank" rel="noreferrer" className="font-mono text-[13px] text-marca hover:underline">{c.externoId}</a><div className="text-[11px] text-slate-500">aberta em {data(c.abertaEm)}</div></td>
                      <td>{c.pedidoExterno ?? "—"}{p?.compradorNome && <div className="text-[11px] text-slate-500">{p.compradorNome}</div>}{p?.vendaId && <Link href={`/vendas/${p.vendaId}`} className="block text-[12px] text-marca hover:underline">venda nº {vendasRec.get(p.vendaId) ?? "…"}</Link>}</td>
                      <td>{motivoReclamacao(c.motivo)}<div className="text-[11px] text-slate-500">{c.tipo === "returns" ? "devolução" : c.etapa === "dispute" ? "em mediação" : "reclamação"}</div></td>
                      <td>{c.status === "opened" ? <Pilula rotulo="Aberta" cor="border-red-300 bg-red-50 text-red-700" /> : <Pilula rotulo="Encerrada" cor="border-slate-300 bg-slate-50 text-slate-600" />}
                        {c.status === "closed" && <div className="mt-1 text-[11px] text-slate-600">{reembolso ? "Reembolso ao comprador" : c.beneficiado?.includes("respondent") ? "A favor do vendedor" : c.resolucao ?? ""}</div>}</td>
                      <td><Pilula rotulo={c.acao === "PENDENTE" && !reembolso && c.status === "closed" ? "Nada a fazer" : ac.rotulo} cor={c.acao === "PENDENTE" && !reembolso && c.status === "closed" ? ACOES.DISPENSADA.cor : ac.cor} />{c.acaoObs && <div className="mt-1 text-[11px] text-slate-600">{c.acaoObs}{c.acaoPor ? ` · ${c.acaoPor}` : ""}</div>}</td>
                      <td className="text-[12px]">
                        {c.acao !== "PENDENTE" ? "—" : c.status === "opened" ? <>Responda ao comprador no Mercado Livre. Se terminar em reembolso, a devolução aparece aqui para você confirmar.</> : reembolso ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <Link href={`/marketplaces/atendimento?aba=reclamacoes&reclamacao=${c.id}`} className="btn h-8 text-[12px]">Ver e confirmar a devolução</Link>
                            <BotaoForm acao={dispensarReclamacaoAcao} campos={{ id: c.id, obs: "" }} rotulo="Não devolver no MXERP" secundario confirmar="Marcar como resolvida sem lançar devolução no MXERP?" />
                          </div>
                        ) : "—"}
                      </td>
                    </tr>
                  );
                })}
                {!reclamacoes.length && <tr><td colSpan={6} className="py-8 text-center text-slate-500">Nenhuma reclamação {todas ? "" : "nos últimos 30 dias"}.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Pagina>
  );
}
