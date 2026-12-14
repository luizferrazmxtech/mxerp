import { notFound } from "next/navigation";
import Link from "@/components/Link";
import { exigirArea } from "@/lib/auth/atual";
import { prisma } from "@/lib/db";
import {
  aceitarDevolucaoCanalAcao, atualizarAtendimentoCanalAcao, devolverCanalAcao, dispensarDevolucaoCanalAcao, enviarMensagemCanalAcao, responderAvaliacaoCanalAcao,
} from "@/lib/marketplaces/motor/acoes";
import { previaDevolucao, reembolso, valorDevolucao, type PreviaDevolucao } from "@/lib/marketplaces/motor/atendimento";
import { canalPorSlug, doCanal, noCanal, oCanal, statusDevolucao } from "@/lib/marketplaces/motor/canais";
import { lojaDoCanal } from "@/lib/marketplaces/motor/loja";
import { dadosPedido } from "@/lib/marketplaces/motor/motor";
import { adaptador } from "@/lib/marketplaces/motor/registro";
import { brl, data, dataHora } from "@/lib/ui/format";
import { Pagina, Pilula } from "@/components/ui/Pagina";
import Resumo, { type Cartao } from "@/components/ui/Resumo";
import BotaoForm from "@/components/marketplaces/BotaoForm";
import OutraEmpresaML from "@/components/marketplaces/OutraEmpresaML";
import SeloCanal from "@/components/marketplaces/SeloCanal";

export const dynamic = "force-dynamic";
export const metadata = { title: "Atendimento do marketplace" };

const ACOES: Record<string, { rotulo: string; cor: string }> = {
  PENDENTE: { rotulo: "A tratar", cor: "border-amber-300 bg-amber-50 text-amber-800" },
  DEVOLVIDA: { rotulo: "Devolução lançada", cor: "border-emerald-300 bg-emerald-50 text-emerald-700" },
  CANCELADA: { rotulo: "Venda cancelada", cor: "border-emerald-300 bg-emerald-50 text-emerald-700" },
  DISPENSADA: { rotulo: "Sem devolução", cor: "border-slate-300 bg-slate-50 text-slate-600" },
};
const estrelas = (n: number | null) => (n ? `${"★".repeat(n)}${"☆".repeat(5 - n)}` : "");

/** Chat, devoluções/cancelamentos e (quando a API deixa) avaliações de um marketplace do motor. */
export default async function AtendimentoCanal({ params, searchParams }: { params: Promise<{ canal: string }>; searchParams: Promise<{ aba?: string; devolucao?: string; todas?: string }> }) {
  const info = canalPorSlug((await params).canal);
  if (!info) notFound();
  const CANAL = info.canal;
  // marketplace que aceita devolução pela API (TikTok); nos outros, aprova-se no painel dele
  const podeAceitar = !!adaptador(CANAL).aceitarDevolucao;
  const RAIZ = `/marketplaces/${info.slug}`;
  const BASE = `${RAIZ}/atendimento`;
  await exigirArea(BASE);
  const sp = await searchParams;
  const { r, liberado, empresaCanal } = await lojaDoCanal(CANAL);
  const titulo = `Atendimento ${doCanal(info)}`;
  const trilha = [{ rotulo: "Vendas", href: "/vendas" }, { rotulo: "Marketplaces", href: "/marketplaces" }, { rotulo: info.nome, href: RAIZ }, { rotulo: "Atendimento" }];
  if (!liberado) return <Pagina titulo={titulo} icone="atendimento" trilha={trilha}><OutraEmpresaML empresa={empresaCanal} marketplace={info.nome} artigo={info.artigo} /></Pagina>;

  // perguntas dos anúncios (Magalu) usam a mesma aba e a mesma tabela das avaliações, sem nota
  const perguntas = !!info.recursos.perguntas && !info.recursos.avaliacoes;
  const temAvaliacoes = info.recursos.avaliacoes || perguntas;
  const abas = [...(info.recursos.devolucoes ? ["devolucoes"] : []), ...(info.recursos.chat ? ["mensagens"] : []), ...(temAvaliacoes ? ["avaliacoes"] : [])];
  const aba = abas.includes(sp.aba ?? "") ? sp.aba! : abas[0] ?? "devolucoes";
  const todas = sp.todas === "1";
  const hrefAba = (a: string, extra: Record<string, string> = {}) => {
    const q = new URLSearchParams({ ...(a === abas[0] ? {} : { aba: a }), ...extra }).toString();
    return `${BASE}${q ? `?${q}` : ""}`;
  };

  const [nAvaliacoes, nRuins, nMensagens, nAbertas, nDevolver] = await Promise.all([
    prisma.perguntaMarketplace.count({ where: { canal: CANAL, status: "UNANSWERED" } }),
    prisma.perguntaMarketplace.count({ where: { canal: CANAL, status: "UNANSWERED", nota: { lte: 3 } } }),
    prisma.pedidoMarketplace.count({ where: { canal: CANAL, mensagensNaoLidas: { gt: 0 } } }),
    prisma.reclamacaoMarketplace.count({ where: { canal: CANAL, status: "opened" } }),
    prisma.reclamacaoMarketplace.count({ where: { canal: CANAL, beneficiado: { contains: "complainant" }, acao: "PENDENTE" } }),
  ]);
  const cartoes: Cartao[] = [
    ...(info.recursos.devolucoes ? [
      { rotulo: "Devoluções abertas", valor: String(nAbertas), legenda: `responda ${noCanal(info)} dentro do prazo`, icone: "alerta", cor: nAbertas ? "vermelho" : "verde", href: hrefAba("devolucoes"), ativo: aba === "devolucoes" } as Cartao,
      { rotulo: "Devoluções para confirmar", valor: String(nDevolver), legenda: "reembolso aceito: confirme a devolução da venda", icone: "atualizar", cor: nDevolver ? "vermelho" : "cinza", href: hrefAba("devolucoes"), ativo: false } as Cartao,
    ] : []),
    ...(info.recursos.chat ? [{ rotulo: "Conversas não lidas", valor: String(nMensagens), legenda: "pedido(s) com mensagem do comprador", icone: "whatsapp", cor: nMensagens ? "amarelo" : "verde", href: hrefAba("mensagens"), ativo: aba === "mensagens" } as Cartao] : []),
    ...(perguntas ? [{ rotulo: "Perguntas sem resposta", valor: String(nAvaliacoes), legenda: "responda rápido: pergunta sem resposta perde venda", icone: "estrela", cor: nAvaliacoes ? "amarelo" : "verde", href: hrefAba("avaliacoes"), ativo: aba === "avaliacoes" } as Cartao] : []),
    ...(info.recursos.avaliacoes ? [{ rotulo: "Avaliações sem resposta", valor: String(nAvaliacoes), legenda: `${nRuins} com 1 a 3 estrelas: responda primeiro essas`, icone: "estrela", cor: nRuins ? "vermelho" : nAvaliacoes ? "amarelo" : "verde", href: hrefAba("avaliacoes"), ativo: aba === "avaliacoes" } as Cartao] : []),
  ];
  const rotulos: Record<string, string> = { devolucoes: `Devoluções e cancelamentos (${nAbertas + nDevolver})`, mensagens: `Chat (${nMensagens})`, avaliacoes: `${perguntas ? "Perguntas" : "Avaliações"} (${nAvaliacoes})` };

  const avaliacoes = aba === "avaliacoes" ? await prisma.perguntaMarketplace.findMany({ where: { canal: CANAL, ...(todas ? {} : { status: "UNANSWERED" }) }, orderBy: todas ? { dataPergunta: "desc" } : [{ nota: "asc" }, { dataPergunta: "asc" }], take: 100 }) : [];
  const anuncios = new Map((await prisma.anuncioMarketplace.findMany({ where: { canal: CANAL, anuncioId: { in: avaliacoes.map((p) => p.anuncioId) } }, select: { anuncioId: true, titulo: true, permalink: true } })).map((a) => [a.anuncioId, a]));
  const pedidos = aba === "mensagens" ? await prisma.pedidoMarketplace.findMany({
    where: { canal: CANAL, etapa: { notIn: ["IGNORADO", "AGUARDANDO_PAGAMENTO"] }, ...(todas ? {} : { OR: [{ mensagensNaoLidas: { gt: 0 } }, { dataPedido: { gte: new Date(Date.now() - 15 * 86400_000) } }] }) },
    orderBy: [{ mensagensNaoLidas: "desc" }, { dataPedido: "desc" }], take: 60,
  }) : [];
  const devolucoes = aba === "devolucoes" ? await prisma.reclamacaoMarketplace.findMany({
    where: { canal: CANAL, ...(todas ? {} : { OR: [{ status: "opened" }, { acao: "PENDENTE", beneficiado: { contains: "complainant" } }, { atualizadaEm: { gte: new Date(Date.now() - 30 * 86400_000) } }] }) },
    orderBy: [{ status: "desc" }, { atualizadaEm: "desc" }], take: 100,
  }) : [];
  const pedidosDev = new Map((await prisma.pedidoMarketplace.findMany({ where: { canal: CANAL, externoId: { in: devolucoes.map((c) => c.pedidoExterno).filter((x): x is string => !!x) } }, select: { externoId: true, vendaId: true, compradorNome: true } })).map((p) => [p.externoId, p]));
  const vendasDev = new Map((await prisma.venda.findMany({ where: { id: { in: [...pedidosDev.values()].map((p) => p.vendaId).filter((x): x is string => !!x) } }, select: { id: true, numero: true } })).map((v) => [v.id, v.numero]));
  let previa: PreviaDevolucao | null = null;
  if (aba === "devolucoes" && sp.devolucao) previa = await previaDevolucao(sp.devolucao).catch(() => null);

  return (
    <Pagina titulo={titulo} icone="atendimento" trilha={trilha}>
      {!r?.refreshTokenCifrado && <p className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">{oCanal(info)} ainda não está conectad{info.artigo}. Configure em <Link href={RAIZ} className="underline">Marketplaces › {info.nome}</Link>.</p>}
      <Resumo cartoes={cartoes} />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <nav className="flex gap-1">{abas.map((a) => <Link key={a} href={hrefAba(a)} className={`aba ${aba === a ? "aba-ativa" : ""}`}>{rotulos[a]}</Link>)}</nav>
        <Link href={hrefAba(aba, todas ? {} : { todas: "1" })} className="text-[13px] text-marca underline">{todas ? "Só o que está pendente" : "Mostrar todas"}</Link>
        {r?.refreshTokenCifrado && <span className="ml-auto flex items-center gap-3 text-[12px] text-slate-500">Atualizado: {r.ultimoAtendimentoEm ? dataHora(r.ultimoAtendimentoEm) : "nunca"} <BotaoForm acao={atualizarAtendimentoCanalAcao} campos={{ canal: CANAL }} rotulo="Atualizar agora" secundario /></span>}
      </div>
      {!info.recursos.avaliacoes && <p className="mb-3 max-w-4xl text-[12px] text-slate-500">{oCanal(info)} não libera as avaliações pela API{perguntas ? " (as perguntas dos anúncios, sim)" : ""}: veja e responda as avaliações pela <a href={info.painel} target="_blank" rel="noreferrer" className="text-marca underline">Central do Vendedor</a>.</p>}

      {aba === "avaliacoes" && (
        <div className="space-y-3">
          {avaliacoes.map((p) => {
            const a = anuncios.get(p.anuncioId);
            return (
              <div key={p.id} className={`cartao p-4 text-[13px] ${p.nota != null && p.nota <= 3 && p.status === "UNANSWERED" ? "border-red-200" : ""}`}>
                <div className="mb-1 flex flex-wrap items-center gap-2 text-[12px] text-slate-500">
                  <span className={`text-[14px] ${p.nota != null && p.nota <= 3 ? "text-red-600" : "text-amber-500"}`}>{estrelas(p.nota)}</span>
                  {a?.permalink ? <a href={a.permalink} target="_blank" rel="noreferrer" className="font-semibold text-marca hover:underline">{a.titulo}</a> : <b className="text-slate-700">{a?.titulo ?? p.anuncioId}</b>}
                  {p.pedidoExterno && <span>· pedido {p.pedidoExterno}</span>}
                  <span className="ml-auto">{dataHora(p.dataPergunta)}</span>
                </div>
                <p className="text-[14px]">{p.texto || <i className="text-slate-400">{perguntas ? "pergunta sem texto" : "avaliação só com estrelas"}</i>}</p>
                {p.status === "UNANSWERED" ? (
                  <BotaoForm acao={responderAvaliacaoCanalAcao} campos={{ id: p.id }} rotulo="Responder" className="mt-2 flex flex-wrap items-end gap-2">
                    <textarea name="texto" rows={2} required maxLength={500} placeholder={perguntas ? "Sua resposta aparece no anúncio para todos os compradores (passa pela moderação)" : "Sua resposta aparece na avaliação para todos os compradores"} className="campo min-w-72 flex-1" />
                  </BotaoForm>
                ) : (
                  <p className="mt-2 rounded bg-slate-50 px-3 py-2 text-slate-700"><b>Resposta:</b> {p.resposta}{p.respondidaEm && <span className="ml-2 text-[11px] text-slate-500">{dataHora(p.respondidaEm)}{p.respondidaPor ? ` · ${p.respondidaPor}` : ""}</span>}</p>
                )}
              </div>
            );
          })}
          {!avaliacoes.length && <div className="cartao py-10 text-center text-[13px] text-slate-500">{perguntas ? (todas ? "Nenhuma pergunta ainda." : "Nenhuma pergunta esperando resposta.") : todas ? "Nenhuma avaliação ainda." : "Nenhuma avaliação esperando resposta."}</div>}
        </div>
      )}

      {aba === "mensagens" && (
        <>
          <p className="mb-3 max-w-4xl text-[13px] text-slate-600">
            {info.chatAjuda ? info.chatAjuda : <>O chat só funciona pelo MXERP se o app tiver a permissão de atendimento ao cliente. Sem ela, use o chat da{" "}
            <a href={info.painel} target="_blank" rel="noreferrer" className="text-marca underline">Central do Vendedor</a>; os avisos de pedido continuam chegando no WhatsApp.</>}
          </p>
          <div className="cartao overflow-x-auto">
            <table className="tabela">
              <thead><tr><th>Pedido</th><th>Comprador</th><th>Itens</th><th className="text-right">Valor</th><th className="text-right">Não lidas</th><th className="min-w-80">Mensagem</th></tr></thead>
              <tbody>
                {pedidos.map((p) => (
                  <tr key={p.id}>
                    <td><span className="inline-flex items-center gap-1"><SeloCanal canal={CANAL} pedido={p.externoId} link /><span className="font-mono text-[13px]">{p.externoId}</span></span><div className="text-[11px] text-slate-500">{data(p.dataPedido)}</div></td>
                    <td>{p.compradorNome ?? "—"}<div className="text-[11px] text-slate-500">{p.compradorApelido}</div></td>
                    <td className="max-w-64 truncate text-[12px]">{dadosPedido(p.dados).itens.map((i) => i.titulo).join(", ")}</td>
                    <td className="text-right">{brl(p.total)}</td>
                    <td className="text-right">{p.mensagensNaoLidas > 0 ? <span className="rounded-full bg-red-600 px-1.5 text-[11px] font-semibold text-white">{p.mensagensNaoLidas}</span> : "—"}</td>
                    <td>
                      <BotaoForm acao={enviarMensagemCanalAcao} campos={{ pedidoId: p.id }} rotulo="Enviar" secundario className="flex flex-wrap items-end gap-2">
                        <textarea name="texto" rows={1} required maxLength={600} placeholder="Mensagem ao comprador" className="campo min-w-60 flex-1" />
                      </BotaoForm>
                    </td>
                  </tr>
                ))}
                {!pedidos.length && <tr><td colSpan={6} className="py-8 text-center text-slate-500">Nenhum pedido nos últimos 15 dias.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}

      {aba === "devolucoes" && (
        <>
          {previa && sp.devolucao && (
            <div className="cartao mb-3 border-red-200 p-4 text-[13px]">
              <b className="text-[14px]">Confirmar a devolução da venda{previa.vendaNumero ? ` nº ${previa.vendaNumero}` : ""}</b>
              {!previa.pode ? <p className="mt-2 text-amber-800">{previa.motivo}</p> : (
                <>
                  <p className="mt-1 text-slate-600">Pedido {previa.pedido} · {previa.itens.map((i) => `${i.quantidade}× ${i.nome}`).join(", ")} · {brl(previa.total)}</p>
                  <p className="mt-2 font-semibold">O que vai acontecer:</p>
                  <ol className="ml-5 list-decimal space-y-0.5">{previa.passos.map((x, i) => <li key={i}>{x}</li>)}</ol>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <BotaoForm acao={devolverCanalAcao} campos={{ id: sp.devolucao }} rotulo={previa.modo === "CANCELAR" ? "Confirmar e cancelar a venda" : "Confirmar devolução e estorno"} perigo confirmar="Confirma? Isso mexe no estoque e no financeiro da venda." />
                    <Link href={hrefAba("devolucoes")} className="btn-sec h-8 text-[12px]">Voltar sem fazer nada</Link>
                  </div>
                </>
              )}
            </div>
          )}
          <div className="cartao overflow-x-auto">
            <table className="tabela">
              <thead><tr><th>Pedido de devolução</th><th>Pedido / venda</th><th>Motivo</th><th>Situação {noCanal(info).replace(/^n[ao] /, "no ")}</th><th>No MXERP</th><th className="min-w-72">O que fazer</th></tr></thead>
              <tbody>
                {devolucoes.map((c) => {
                  const p = c.pedidoExterno ? pedidosDev.get(c.pedidoExterno) : null;
                  const ac = ACOES[c.acao] ?? ACOES.PENDENTE;
                  const temReembolso = reembolso(c);
                  const valor = valorDevolucao(c.dados);
                  const nada = c.acao === "PENDENTE" && !temReembolso && c.status === "closed";
                  return (
                    <tr key={c.id}>
                      <td>
                        {info.linkDevolucao ? <a href={info.linkDevolucao(c.externoId)} target="_blank" rel="noreferrer" className="font-mono text-[13px] text-marca hover:underline">{c.externoId}</a> : <span className="font-mono text-[13px]">{c.externoId}</span>}
                        <div className="text-[11px] text-slate-500">{c.tipo === "cancellation" ? "cancelamento" : "devolução"} · aberta em {data(c.abertaEm)}{valor ? ` · ${brl(valor)}` : ""}</div>
                      </td>
                      <td>{c.pedidoExterno ?? "—"}{p?.compradorNome && <div className="text-[11px] text-slate-500">{p.compradorNome}</div>}{p?.vendaId && <Link href={`/vendas/${p.vendaId}`} className="block text-[12px] text-marca hover:underline">venda nº {vendasDev.get(p.vendaId) ?? "…"}</Link>}</td>
                      <td>{c.motivo ?? "—"}{c.resolucao && <div className="max-w-56 text-[11px] text-slate-500">{c.resolucao}</div>}</td>
                      <td><Pilula rotulo={statusDevolucao(c.etapa)} cor={c.status === "opened" ? "border-red-300 bg-red-50 text-red-700" : "border-slate-300 bg-slate-50 text-slate-600"} /></td>
                      <td><Pilula rotulo={nada ? "Nada a fazer" : ac.rotulo} cor={nada ? ACOES.DISPENSADA.cor : ac.cor} />{c.acaoObs && <div className="mt-1 text-[11px] text-slate-600">{c.acaoObs}{c.acaoPor ? ` · ${c.acaoPor}` : ""}</div>}</td>
                      <td className="text-[12px]">
                        {c.acao !== "PENDENTE" ? "—" : c.status === "opened" && !(temReembolso && !podeAceitar) ? (
                          podeAceitar ? (
                            <div className="space-y-1">
                              <p>Responda ou recuse na Central do Vendedor. Se for aceitar, dá para aceitar daqui:</p>
                              <BotaoForm acao={aceitarDevolucaoCanalAcao} campos={{ id: c.id }} rotulo={`Aceitar ${noCanal(info)}`} secundario perigo
                                confirmar={`Aceitar ${c.tipo === "cancellation" ? "o cancelamento" : "a devolução"} ${c.externoId} ${noCanal(info)}? O comprador recebe o reembolso${valor ? ` de ${brl(valor)}` : ""} e isso não pode ser desfeito.`} />
                            </div>
                          ) : <p>Aprove ou recuse no painel {doCanal(info)}. Quando houver reembolso, a confirmação da devolução aparece aqui.</p>
                        ) : temReembolso ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <Link href={hrefAba("devolucoes", { devolucao: c.id })} className="btn h-8 text-[12px]">Ver e confirmar a devolução</Link>
                            <BotaoForm acao={dispensarDevolucaoCanalAcao} campos={{ id: c.id, obs: "" }} rotulo="Não devolver no MXERP" secundario confirmar="Marcar como resolvida sem lançar devolução no MXERP?" />
                          </div>
                        ) : "—"}
                      </td>
                    </tr>
                  );
                })}
                {!devolucoes.length && <tr><td colSpan={6} className="py-8 text-center text-slate-500">Nenhuma devolução ou cancelamento {todas ? "" : "nos últimos 30 dias"}.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Pagina>
  );
}
