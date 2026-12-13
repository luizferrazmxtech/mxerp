import Link from "@/components/Link";
import { exigirArea } from "@/lib/auth/atual";
import { prisma } from "@/lib/db";
import {
  aceitarDevolucaoShopeeAcao, atualizarAtendimentoShopeeAcao, devolverShopeeAcao, dispensarDevolucaoShopeeAcao, enviarMensagemShopeeAcao, responderAvaliacaoShopeeAcao,
} from "@/lib/marketplaces/acoesShopee";
import { motivoDevolucaoShopee, previaDevolucaoShopee, reembolsoShopee, type PreviaDevolucaoShopee } from "@/lib/marketplaces/atendimentoShopee";
import { lojaDaShopee } from "@/lib/marketplaces/lojaShopee";
import { CANAL_SHOPEE, STATUS_DEVOLUCAO_SHOPEE } from "@/lib/marketplaces/tiposShopee";
import { brl, data, dataHora } from "@/lib/ui/format";
import { Pagina, Pilula } from "@/components/ui/Pagina";
import Resumo, { type Cartao } from "@/components/ui/Resumo";
import BotaoForm from "@/components/marketplaces/BotaoForm";
import OutraEmpresaML from "@/components/marketplaces/OutraEmpresaML";
import SeloShopee from "@/components/marketplaces/SeloShopee";

export const dynamic = "force-dynamic";
export const metadata = { title: "Atendimento da Shopee" };

const BASE = "/marketplaces/shopee/atendimento";
const ACOES: Record<string, { rotulo: string; cor: string }> = {
  PENDENTE: { rotulo: "A tratar", cor: "border-amber-300 bg-amber-50 text-amber-800" },
  DEVOLVIDA: { rotulo: "Devolução lançada", cor: "border-emerald-300 bg-emerald-50 text-emerald-700" },
  CANCELADA: { rotulo: "Venda cancelada", cor: "border-emerald-300 bg-emerald-50 text-emerald-700" },
  DISPENSADA: { rotulo: "Sem devolução", cor: "border-slate-300 bg-slate-50 text-slate-600" },
};
const estrelas = (n: number | null) => (n ? `${"★".repeat(n)}${"☆".repeat(5 - n)}` : "");

export default async function AtendimentoShopee({ searchParams }: { searchParams: Promise<{ aba?: string; devolucao?: string; todas?: string }> }) {
  await exigirArea(BASE);
  const sp = await searchParams;
  const { r, liberado, empresaShopee } = await lojaDaShopee();
  const trilha = [{ rotulo: "Vendas", href: "/vendas" }, { rotulo: "Marketplaces", href: "/marketplaces" }, { rotulo: "Shopee", href: "/marketplaces/shopee" }, { rotulo: "Atendimento" }];
  if (!liberado) return <Pagina titulo="Atendimento da Shopee" icone="atendimento" trilha={trilha}><OutraEmpresaML empresa={empresaShopee} marketplace="Shopee" /></Pagina>;
  const aba = ["mensagens", "devolucoes"].includes(sp.aba ?? "") ? sp.aba! : "avaliacoes";
  const todas = sp.todas === "1";

  const [nAvaliacoes, nRuins, nMensagens, nAbertas, nDevolver] = await Promise.all([
    prisma.perguntaMarketplace.count({ where: { canal: CANAL_SHOPEE, status: "UNANSWERED" } }),
    prisma.perguntaMarketplace.count({ where: { canal: CANAL_SHOPEE, status: "UNANSWERED", nota: { lte: 3 } } }),
    prisma.pedidoMarketplace.count({ where: { canal: CANAL_SHOPEE, mensagensNaoLidas: { gt: 0 } } }),
    prisma.reclamacaoMarketplace.count({ where: { canal: CANAL_SHOPEE, status: "opened" } }),
    prisma.reclamacaoMarketplace.count({ where: { canal: CANAL_SHOPEE, beneficiado: { contains: "complainant" }, acao: "PENDENTE" } }),
  ]);
  const cartoes: Cartao[] = [
    { rotulo: "Avaliações sem resposta", valor: String(nAvaliacoes), legenda: `${nRuins} com 1 a 3 estrelas: responda primeiro essas`, icone: "estrela", cor: nRuins ? "vermelho" : nAvaliacoes ? "amarelo" : "verde", href: BASE, ativo: aba === "avaliacoes" },
    { rotulo: "Conversas não lidas", valor: String(nMensagens), legenda: "pedido(s) com mensagem do comprador", icone: "whatsapp", cor: nMensagens ? "amarelo" : "verde", href: `${BASE}?aba=mensagens`, ativo: aba === "mensagens" },
    { rotulo: "Devoluções abertas", valor: String(nAbertas), legenda: "responda na Central do Vendedor dentro do prazo", icone: "alerta", cor: nAbertas ? "vermelho" : "verde", href: `${BASE}?aba=devolucoes`, ativo: aba === "devolucoes" },
    { rotulo: "Devoluções para confirmar", valor: String(nDevolver), legenda: "reembolso aceito: confirme a devolução da venda", icone: "atualizar", cor: nDevolver ? "vermelho" : "cinza", href: `${BASE}?aba=devolucoes`, ativo: false },
  ];
  const link = (a: string, rot: string) => <Link href={`${BASE}${a === "avaliacoes" ? "" : `?aba=${a}`}`} className={`aba ${aba === a ? "aba-ativa" : ""}`}>{rot}</Link>;

  const avaliacoes = aba === "avaliacoes" ? await prisma.perguntaMarketplace.findMany({ where: { canal: CANAL_SHOPEE, ...(todas ? {} : { status: "UNANSWERED" }) }, orderBy: todas ? { dataPergunta: "desc" } : [{ nota: "asc" }, { dataPergunta: "asc" }], take: 100 }) : [];
  const anuncios = new Map((await prisma.anuncioMarketplace.findMany({ where: { canal: CANAL_SHOPEE, anuncioId: { in: avaliacoes.map((p) => p.anuncioId) } }, select: { anuncioId: true, titulo: true, permalink: true } })).map((a) => [a.anuncioId, a]));
  const pedidos = aba === "mensagens" ? await prisma.pedidoMarketplace.findMany({
    where: { canal: CANAL_SHOPEE, etapa: { notIn: ["IGNORADO", "AGUARDANDO_PAGAMENTO"] }, ...(todas ? {} : { OR: [{ mensagensNaoLidas: { gt: 0 } }, { dataPedido: { gte: new Date(Date.now() - 15 * 86400_000) } }] }) },
    orderBy: [{ mensagensNaoLidas: "desc" }, { dataPedido: "desc" }], take: 60,
  }) : [];
  const devolucoes = aba === "devolucoes" ? await prisma.reclamacaoMarketplace.findMany({
    where: { canal: CANAL_SHOPEE, ...(todas ? {} : { OR: [{ status: "opened" }, { acao: "PENDENTE", beneficiado: { contains: "complainant" } }, { atualizadaEm: { gte: new Date(Date.now() - 30 * 86400_000) } }] }) },
    orderBy: [{ status: "desc" }, { atualizadaEm: "desc" }], take: 100,
  }) : [];
  const pedidosDev = new Map((await prisma.pedidoMarketplace.findMany({ where: { canal: CANAL_SHOPEE, externoId: { in: devolucoes.map((c) => c.pedidoExterno).filter((x): x is string => !!x) } }, select: { externoId: true, vendaId: true, compradorNome: true } })).map((p) => [p.externoId, p]));
  const vendasDev = new Map((await prisma.venda.findMany({ where: { id: { in: [...pedidosDev.values()].map((p) => p.vendaId).filter((x): x is string => !!x) } }, select: { id: true, numero: true } })).map((v) => [v.id, v.numero]));
  let previa: PreviaDevolucaoShopee | null = null;
  if (aba === "devolucoes" && sp.devolucao) previa = await previaDevolucaoShopee(sp.devolucao).catch(() => null);

  return (
    <Pagina titulo="Atendimento da Shopee" icone="atendimento" trilha={trilha}>
      {!r?.refreshTokenCifrado && <p className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">A Shopee ainda não está conectada. Configure em <Link href="/marketplaces/shopee" className="underline">Marketplaces › Shopee</Link>.</p>}
      <Resumo cartoes={cartoes} />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <nav className="flex gap-1">{link("avaliacoes", `Avaliações (${nAvaliacoes})`)}{link("mensagens", `Chat (${nMensagens})`)}{link("devolucoes", `Devoluções (${nAbertas + nDevolver})`)}</nav>
        <Link href={`${BASE}?${new URLSearchParams({ ...(aba === "avaliacoes" ? {} : { aba }), ...(todas ? {} : { todas: "1" }) })}`} className="text-[13px] text-marca underline">{todas ? "Só o que está pendente" : "Mostrar todas"}</Link>
        {r?.refreshTokenCifrado && <span className="ml-auto flex items-center gap-3 text-[12px] text-slate-500">Atualizado: {r.ultimoAtendimentoEm ? dataHora(r.ultimoAtendimentoEm) : "nunca"} <BotaoForm acao={atualizarAtendimentoShopeeAcao} rotulo="Atualizar agora" secundario /></span>}
      </div>

      {aba === "avaliacoes" && (
        <div className="space-y-3">
          {avaliacoes.map((p) => {
            const a = anuncios.get(p.anuncioId);
            return (
              <div key={p.id} className={`cartao p-4 text-[13px] ${p.nota != null && p.nota <= 3 && p.status === "UNANSWERED" ? "border-red-200" : ""}`}>
                <div className="mb-1 flex flex-wrap items-center gap-2 text-[12px] text-slate-500">
                  <span className={`text-[14px] ${p.nota != null && p.nota <= 3 ? "text-red-600" : "text-amber-500"}`}>{estrelas(p.nota)}</span>
                  {a?.permalink ? <a href={a.permalink} target="_blank" rel="noreferrer" className="font-semibold text-marca hover:underline">{a.titulo}</a> : <b className="text-slate-700">{a?.titulo ?? p.anuncioId}</b>}
                  {p.compradorId && <span>· {p.compradorId}</span>}{p.pedidoExterno && <span>· pedido {p.pedidoExterno}</span>}
                  <span className="ml-auto">{dataHora(p.dataPergunta)}</span>
                </div>
                <p className="text-[14px]">{p.texto || <i className="text-slate-400">avaliação só com estrelas</i>}</p>
                {p.status === "UNANSWERED" ? (
                  <BotaoForm acao={responderAvaliacaoShopeeAcao} campos={{ id: p.id }} rotulo="Responder" className="mt-2 flex flex-wrap items-end gap-2">
                    <textarea name="texto" rows={2} required maxLength={500} placeholder="Sua resposta aparece na avaliação para todos os compradores (até 500 caracteres)" className="campo min-w-72 flex-1" />
                  </BotaoForm>
                ) : (
                  <p className="mt-2 rounded bg-slate-50 px-3 py-2 text-slate-700"><b>Resposta:</b> {p.resposta}{p.respondidaEm && <span className="ml-2 text-[11px] text-slate-500">{dataHora(p.respondidaEm)}{p.respondidaPor ? ` · ${p.respondidaPor}` : " · respondida na Shopee"}</span>}</p>
                )}
              </div>
            );
          })}
          {!avaliacoes.length && <div className="cartao py-10 text-center text-[13px] text-slate-500">{todas ? "Nenhuma avaliação ainda." : "Nenhuma avaliação esperando resposta."}</div>}
        </div>
      )}

      {aba === "mensagens" && (
        <>
          <p className="mb-3 max-w-4xl text-[13px] text-slate-600">
            O chat da Shopee só funciona pelo MXERP se o app tiver a permissão de <b>Seller Chat</b> (a Shopee libera por pedido). Sem ela, use o chat da{" "}
            <a href="https://seller.shopee.com.br/webchat/conversations" target="_blank" rel="noreferrer" className="text-marca underline">Central do Vendedor</a>; os avisos de pedido continuam chegando no WhatsApp.
          </p>
          <div className="cartao overflow-x-auto">
            <table className="tabela">
              <thead><tr><th>Pedido</th><th>Comprador</th><th>Itens</th><th className="text-right">Valor</th><th className="text-right">Não lidas</th><th className="min-w-80">Mensagem</th></tr></thead>
              <tbody>
                {pedidos.map((p) => (
                  <tr key={p.id}>
                    <td><span className="inline-flex items-center gap-1"><SeloShopee pedido={p.externoId} link /><span className="font-mono text-[13px]">{p.externoId}</span></span><div className="text-[11px] text-slate-500">{data(p.dataPedido)}</div></td>
                    <td>{p.compradorNome ?? "—"}<div className="text-[11px] text-slate-500">{p.compradorApelido}</div></td>
                    <td className="max-w-64 truncate text-[12px]">{((p.dados as { item_list?: { item_name: string }[] }).item_list ?? []).map((i) => i.item_name).join(", ")}</td>
                    <td className="text-right">{brl(p.total)}</td>
                    <td className="text-right">{p.mensagensNaoLidas > 0 ? <span className="rounded-full bg-red-600 px-1.5 text-[11px] font-semibold text-white">{p.mensagensNaoLidas}</span> : "—"}</td>
                    <td>
                      <BotaoForm acao={enviarMensagemShopeeAcao} campos={{ pedidoId: p.id }} rotulo="Enviar" secundario className="flex flex-wrap items-end gap-2">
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
                    <BotaoForm acao={devolverShopeeAcao} campos={{ id: sp.devolucao }} rotulo={previa.modo === "CANCELAR" ? "Confirmar e cancelar a venda" : "Confirmar devolução e estorno"} perigo confirmar="Confirma? Isso mexe no estoque e no financeiro da venda." />
                    <Link href={`${BASE}?aba=devolucoes`} className="btn-sec h-8 text-[12px]">Voltar sem fazer nada</Link>
                  </div>
                </>
              )}
            </div>
          )}
          <div className="cartao overflow-x-auto">
            <table className="tabela">
              <thead><tr><th>Devolução</th><th>Pedido / venda</th><th>Motivo</th><th>Situação na Shopee</th><th>No MXERP</th><th className="min-w-72">O que fazer</th></tr></thead>
              <tbody>
                {devolucoes.map((c) => {
                  const p = c.pedidoExterno ? pedidosDev.get(c.pedidoExterno) : null;
                  const ac = ACOES[c.acao] ?? ACOES.PENDENTE;
                  const reembolso = reembolsoShopee(c);
                  const valor = Number((c.dados as { refund_amount?: number }).refund_amount ?? 0);
                  return (
                    <tr key={c.id}>
                      <td><a href={`https://seller.shopee.com.br/portal/sale/return?search=${c.externoId}`} target="_blank" rel="noreferrer" className="font-mono text-[13px] text-marca hover:underline">{c.externoId}</a><div className="text-[11px] text-slate-500">aberta em {data(c.abertaEm)}{valor ? ` · ${brl(valor)}` : ""}</div></td>
                      <td>{c.pedidoExterno ?? "—"}{p?.compradorNome && <div className="text-[11px] text-slate-500">{p.compradorNome}</div>}{p?.vendaId && <Link href={`/vendas/${p.vendaId}`} className="block text-[12px] text-marca hover:underline">venda nº {vendasDev.get(p.vendaId) ?? "…"}</Link>}</td>
                      <td>{motivoDevolucaoShopee(c.motivo)}{c.resolucao && <div className="max-w-56 text-[11px] text-slate-500">{c.resolucao}</div>}</td>
                      <td><Pilula rotulo={STATUS_DEVOLUCAO_SHOPEE[c.etapa] ?? c.etapa} cor={c.status === "opened" ? "border-red-300 bg-red-50 text-red-700" : "border-slate-300 bg-slate-50 text-slate-600"} /></td>
                      <td><Pilula rotulo={c.acao === "PENDENTE" && !reembolso && c.status === "closed" ? "Nada a fazer" : ac.rotulo} cor={c.acao === "PENDENTE" && !reembolso && c.status === "closed" ? ACOES.DISPENSADA.cor : ac.cor} />{c.acaoObs && <div className="mt-1 text-[11px] text-slate-600">{c.acaoObs}{c.acaoPor ? ` · ${c.acaoPor}` : ""}</div>}</td>
                      <td className="text-[12px]">
                        {c.acao !== "PENDENTE" ? "—" : c.status === "opened" ? (
                          <div className="space-y-1">
                            <p>Responda ou conteste na Central do Vendedor. Se for aceitar o reembolso, dá para aceitar daqui:</p>
                            <BotaoForm acao={aceitarDevolucaoShopeeAcao} campos={{ id: c.id }} rotulo="Aceitar a devolução na Shopee" secundario perigo
                              confirmar={`Aceitar a devolução ${c.externoId} na Shopee? O comprador recebe o reembolso${valor ? ` de ${brl(valor)}` : ""} e isso não pode ser desfeito.`} />
                          </div>
                        ) : reembolso ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <Link href={`${BASE}?aba=devolucoes&devolucao=${c.id}`} className="btn h-8 text-[12px]">Ver e confirmar a devolução</Link>
                            <BotaoForm acao={dispensarDevolucaoShopeeAcao} campos={{ id: c.id, obs: "" }} rotulo="Não devolver no MXERP" secundario confirmar="Marcar como resolvida sem lançar devolução no MXERP?" />
                          </div>
                        ) : "—"}
                      </td>
                    </tr>
                  );
                })}
                {!devolucoes.length && <tr><td colSpan={6} className="py-8 text-center text-slate-500">Nenhuma devolução {todas ? "" : "nos últimos 30 dias"}.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Pagina>
  );
}
