import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { naLoja } from "@/lib/empresa/loja";
import { diaSP } from "@/lib/datas";
import { alterarSituacaoPedido, registrarDevolucao } from "@/lib/vendas/pedidos";
import { enviarWhatsapp, type TransporteWhatsapp } from "@/lib/whatsapp/mxchat";
import { ClienteShopee, ShopeeError, historicoShopee, integracaoShopee, type DepsShopee, type PedidoShopee } from "./shopee";
import { CANAL_SHOPEE, STATUS_DEVOLUCAO_SHOPEE } from "./tiposShopee";

/**
 * Atendimento da Shopee dentro do MXERP:
 *  - avaliações dos compradores (a Shopee não tem "perguntas" como o Mercado Livre): ver e responder daqui;
 *  - chat com o comprador (Seller Chat): conversas não lidas por pedido e responder daqui. A Shopee só libera o chat
 *    para apps aprovados; sem a liberação, a tela mostra o aviso e o link da Central do Vendedor;
 *  - devoluções/reembolsos: o MXERP mostra o que a Shopee decidiu e PROPÕE a devolução da venda e o estorno. Nada é
 *    lançado (nem aceito na Shopee) sem alguém confirmar na tela.
 * O que chega de novo avisa no WhatsApp (MXChat) os números da configuração, uma vez só.
 */

export type DepsAtendimentoShopee = DepsShopee & { whatsapp?: TransporteWhatsapp };

const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const curto = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const deSeg = (s: number | null | undefined) => (s ? new Date(Number(s) * 1000) : new Date());

/** Manda o aviso para os números da configuração. Falha de WhatsApp não derruba a sincronização. */
export async function avisarShopee(texto: string, deps: { whatsapp?: TransporteWhatsapp } = {}) {
  const r = await integracaoShopee();
  if (!r?.avisoNumeros.length) return 0;
  let n = 0;
  for (const numero of r.avisoNumeros) {
    try { await enviarWhatsapp({ numero, texto, entidade: "SHOPEE", automatica: true }, { transporte: deps.whatsapp }); n++; } catch { /* fica no histórico do WhatsApp */ }
  }
  return n;
}

// ---------- avaliações

type ComentarioShopee = {
  comment_id: number; comment?: string; buyer_username?: string; order_sn?: string; item_id: number; rating_star?: number; create_time: number;
  comment_reply?: { reply?: string; hidden?: boolean } | null;
};

/** Avaliações dos últimos dias (até 500), gravadas como "pergunta" com nota. */
export async function sincronizarAvaliacoesShopee(sh: ClienteShopee) {
  let cursor = "", n = 0;
  for (let volta = 0; volta < 5; volta++) {
    const r = await sh.get<{ item_comment_list?: ComentarioShopee[]; more?: boolean; next_cursor?: string }>("/api/v2/product/get_comment", { cursor, page_size: 100 });
    for (const c of r.item_comment_list ?? []) {
      const resposta = c.comment_reply?.reply?.trim() || null;
      const dados = {
        anuncioId: String(c.item_id), texto: c.comment ?? "", status: resposta ? "ANSWERED" : "UNANSWERED", dataPergunta: deSeg(c.create_time),
        compradorId: c.buyer_username ?? null, nota: c.rating_star ?? null, pedidoExterno: c.order_sn ?? null,
        ...(resposta ? { resposta } : {}),
      };
      const chave = { canal_externoId: { canal: CANAL_SHOPEE, externoId: String(c.comment_id) } };
      const antes = await prisma.perguntaMarketplace.findUnique({ where: chave, select: { respondidaEm: true } });
      await prisma.perguntaMarketplace.upsert({
        where: chave, create: { canal: CANAL_SHOPEE, externoId: String(c.comment_id), ...dados, ...(resposta ? { respondidaEm: new Date() } : {}) },
        update: { ...dados, ...(resposta && !antes?.respondidaEm ? { respondidaEm: new Date() } : {}) },
      });
      n++;
    }
    if (!r.more || !r.next_cursor) break;
    cursor = r.next_cursor;
  }
  return n;
}

export async function responderAvaliacaoShopee(id: string, texto: string, usuarioNome: string, deps: DepsShopee = {}) {
  const q = await prisma.perguntaMarketplace.findUniqueOrThrow({ where: { id } });
  const t = texto.trim();
  if (!t) throw new ShopeeError("Escreva a resposta");
  if (t.length > 500) throw new ShopeeError("A resposta da avaliação vai até 500 caracteres");
  const sh = await ClienteShopee.criar(deps);
  const r = await sh.post<{ result_list?: { comment_id: number; fail_message?: string }[] }>("/api/v2/product/reply_comment", { comment_list: [{ comment_id: Number(q.externoId), comment: t }] });
  const falha = r.result_list?.find((x) => x.fail_message)?.fail_message;
  if (falha) throw new ShopeeError(`A Shopee recusou a resposta: ${falha}`);
  await prisma.perguntaMarketplace.update({ where: { id }, data: { status: "ANSWERED", resposta: t, respondidaEm: new Date(), respondidaPor: usuarioNome } });
}

// ---------- chat (Seller Chat)

type Conversa = { conversation_id: string | number; to_id?: number; to_name?: string; unread_count?: number; latest_message_content?: { text?: string } | null };

/** Conversas não lidas → marca nos pedidos do comprador. Sem permissão de chat no app, devolve o aviso. */
export async function sincronizarChatShopee(sh: ClienteShopee): Promise<number | { semPermissao: string }> {
  const resp = await sh.chamar("GET", "/api/v2/sellerchat/get_conversation_list", { direction: "latest", type: "unread", page_size: 50 });
  let j: { error?: string; message?: string; response?: { conversations?: Conversa[] } } = {};
  try { j = JSON.parse(resp.corpo); } catch { /* abaixo */ }
  if (resp.status !== 200 || j.error) return { semPermissao: j.message || j.error || `HTTP ${resp.status}` };
  const conversas = (j.response?.conversations ?? []).filter((c) => Number(c.unread_count ?? 0) > 0);
  const comMsg = new Set<string>();
  for (const c of conversas) {
    const p = await prisma.pedidoMarketplace.findFirst({ where: { canal: CANAL_SHOPEE, compradorApelido: c.to_name ?? "__" }, orderBy: { dataPedido: "desc" }, select: { id: true, mensagensNaoLidas: true } });
    if (!p) continue;
    comMsg.add(p.id);
    if (p.mensagensNaoLidas !== Number(c.unread_count)) await prisma.pedidoMarketplace.update({ where: { id: p.id }, data: { mensagensNaoLidas: Number(c.unread_count), mensagemEm: new Date(), mensagemAvisadaEm: null } });
  }
  await prisma.pedidoMarketplace.updateMany({ where: { canal: CANAL_SHOPEE, mensagensNaoLidas: { gt: 0 }, id: { notIn: [...comMsg] } }, data: { mensagensNaoLidas: 0 } });
  return conversas.length;
}

/** Mensagem para o comprador de um pedido, pelo chat da Shopee. */
export async function enviarMensagemShopee(pedidoId: string, texto: string, deps: DepsShopee = {}) {
  const p = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { id: pedidoId } });
  const t = texto.trim();
  if (!t) throw new ShopeeError("Escreva a mensagem");
  const comprador = (p.dados as unknown as PedidoShopee).buyer_user_id;
  if (!comprador) throw new ShopeeError("O pedido não tem o comprador: abra o chat na Central do Vendedor");
  const sh = await ClienteShopee.criar(deps);
  await sh.post("/api/v2/sellerchat/send_message", { to_id: Number(comprador), message_type: "text", content: { text: t } });
  await prisma.pedidoMarketplace.update({ where: { id: p.id }, data: { mensagensNaoLidas: 0 } });
  if (p.vendaId) await historicoShopee(p.vendaId, `Mensagem enviada ao comprador pela Shopee: "${curto(t, 200)}"`);
}

// ---------- devoluções

type DevolucaoShopee = {
  return_sn: string | number; order_sn: string; status: string; reason?: string; text_reason?: string; refund_amount?: number;
  create_time: number; update_time?: number; negotiation_status?: string;
};

export const MOTIVOS_DEVOLUCAO_SHOPEE: Record<string, string> = {
  NOT_RECEIPT: "Não recebeu o pedido", WRONG_ITEM: "Produto errado", ITEM_DAMAGED: "Produto danificado", DIFFERENT_DESCRIPTION: "Diferente do anúncio",
  ITEM_MISSING: "Faltando item", MUTUAL_AGREE: "Acordo com o vendedor", OTHER: "Outro", ITEM_WRONGDAMAGED: "Errado ou danificado",
  CHANGE_MIND: "Desistiu da compra", ITEM_FAKE: "Produto falsificado", PHYSICAL_DMG: "Dano físico", FUNCTIONAL_DMG: "Não funciona",
};
export const motivoDevolucaoShopee = (m: string | null) => (m ? MOTIVOS_DEVOLUCAO_SHOPEE[m] ?? m : "—");
const ENCERRADAS = new Set(["CLOSED", "CANCELLED", "ACCEPTED", "REFUND_PAID"]);
const REEMBOLSADAS = new Set(["ACCEPTED", "REFUND_PAID"]);

async function gravarDevolucao(c: DevolucaoShopee) {
  const status = ENCERRADAS.has(c.status) ? "closed" : "opened";
  const dados = {
    pedidoExterno: c.order_sn, tipo: "returns", etapa: c.status, status, motivo: c.reason ?? null, resolucao: c.text_reason ?? null,
    beneficiado: REEMBOLSADAS.has(c.status) ? "complainant" : null, abertaEm: deSeg(c.create_time), atualizadaEm: deSeg(c.update_time ?? c.create_time),
    dados: c as unknown as Prisma.InputJsonValue,
  };
  const chave = { canal_externoId: { canal: CANAL_SHOPEE, externoId: String(c.return_sn) } };
  const antes = await prisma.reclamacaoMarketplace.findUnique({ where: chave, select: { beneficiado: true } });
  // virou reembolso: avisa de novo (agora há uma devolução para confirmar)
  const reavisar = !!antes && !antes.beneficiado && dados.beneficiado === "complainant";
  return prisma.reclamacaoMarketplace.upsert({ where: chave, create: { canal: CANAL_SHOPEE, externoId: String(c.return_sn), ...dados }, update: { ...dados, ...(reavisar ? { avisadoEm: null } : {}) } });
}

/** Devoluções criadas nos últimos 60 dias (a Shopee aceita 15 dias por consulta). */
export async function sincronizarDevolucoesShopee(sh: ClienteShopee, agora = new Date()) {
  let n = 0;
  for (let fim = agora.getTime(); fim > agora.getTime() - 60 * 86400_000; fim -= 15 * 86400_000) {
    const ini = fim - 15 * 86400_000 + 1000;
    for (let pag = 0; pag < 20; pag++) {
      const r = await sh.get<{ return?: DevolucaoShopee[]; more?: boolean }>("/api/v2/returns/get_return_list", { page_no: pag, page_size: 50, create_time_from: Math.floor(ini / 1000), create_time_to: Math.floor(fim / 1000) });
      for (const c of r.return ?? []) { await gravarDevolucao(c); n++; }
      if (!r.more) break;
    }
  }
  return n;
}

export const reembolsoShopee = (c: { beneficiado: string | null }) => !!c.beneficiado?.includes("complainant");

export type PreviaDevolucaoShopee = {
  pode: boolean; motivo?: string; modo?: "CANCELAR" | "DEVOLVER"; vendaId?: string; vendaNumero?: number; pedido?: string;
  itens: { nome: string; quantidade: number }[]; total: number; liquido: number; tarifa: number; passos: string[];
};

/** O que a confirmação vai fazer, em palavras: nada é lançado aqui. */
export async function previaDevolucaoShopee(reclamacaoId: string): Promise<PreviaDevolucaoShopee> {
  const c = await prisma.reclamacaoMarketplace.findUniqueOrThrow({ where: { id: reclamacaoId } });
  const vazio = { itens: [], total: 0, liquido: 0, tarifa: 0, passos: [] };
  if (c.acao !== "PENDENTE") return { pode: false, motivo: "Esta devolução já foi tratada", ...vazio };
  const p = c.pedidoExterno ? await prisma.pedidoMarketplace.findUnique({ where: { canal_externoId: { canal: CANAL_SHOPEE, externoId: c.pedidoExterno } } }) : null;
  if (!p?.vendaId) return { pode: false, motivo: "O pedido desta devolução não virou venda no MXERP: não há o que devolver", ...vazio };
  const v = await prisma.venda.findUniqueOrThrow({ where: { id: p.vendaId }, include: { itens: { include: { produto: { select: { nome: true } } } }, devolucoes: { select: { id: true } } } });
  const itens = v.itens.map((i) => ({ nome: i.produto?.nome ?? i.descricao ?? "Produto", quantidade: Number(i.quantidade) }));
  const base = { vendaId: v.id, vendaNumero: v.numero, pedido: p.externoId, itens, total: Number(v.total), liquido: Number(p.liquido ?? 0), tarifa: Number(p.tarifa ?? 0) };
  if (v.situacao === "CANCELADA") return { pode: false, motivo: `A venda nº ${v.numero} já está cancelada`, ...base, passos: [] };
  if (v.devolucoes.length) return { pode: false, motivo: `A venda nº ${v.numero} já tem devolução lançada`, ...base, passos: [] };
  if (p.etapa !== "LIBERADO") {
    return { pode: true, modo: "CANCELAR", ...base, passos: [`Cancelar a venda nº ${v.numero} (a Shopee ainda não tinha repassado o dinheiro)`, "Devolver os produtos ao estoque", "Apagar a conta a receber em aberto"] };
  }
  return {
    pode: true, modo: "DEVOLVER", ...base,
    passos: [
      `Lançar a devolução da venda nº ${v.numero}: os produtos voltam ao estoque`,
      `Lançar o estorno de ${reais(base.liquido || base.total)} como pago na conta da Shopee, hoje (${reais(base.total)} devolvidos ao comprador${base.tarifa ? ` menos ${reais(base.tarifa)} de tarifas que a Shopee devolve` : ""})`,
      "Confira depois o valor na carteira da Shopee",
    ],
  };
}

/** Confirmação da tela: cancela a venda (sem repasse) ou lança a devolução com o estorno pago na conta da Shopee. */
export async function devolverShopee(reclamacaoId: string, usuario: { id: string; nome: string }) {
  const c = await prisma.reclamacaoMarketplace.findUniqueOrThrow({ where: { id: reclamacaoId } });
  const pr = await previaDevolucaoShopee(reclamacaoId);
  if (!pr.pode || !pr.vendaId) throw new ShopeeError(pr.motivo ?? "Não é possível devolver esta venda");
  const r = (await integracaoShopee())!;
  const marcar = (acao: string, obs: string) => prisma.reclamacaoMarketplace.update({ where: { id: c.id }, data: { acao, acaoEm: new Date(), acaoPor: usuario.nome, acaoObs: obs } });
  return naLoja(r.empresaId, async () => {
    if (pr.modo === "CANCELAR") {
      const cancel = await prisma.situacaoVendaConfig.findFirst({ where: { estoque: "NAO", financeiro: false }, orderBy: { ordem: "asc" } });
      if (!cancel) throw new ShopeeError("Cadastre uma situação de venda de cancelamento (não lança estoque nem financeiro)");
      await alterarSituacaoPedido(pr.vendaId!, cancel.id, usuario, { observacao: `Devolução ${c.externoId} da Shopee: reembolso ao comprador, venda cancelada` });
      await prisma.pedidoMarketplace.updateMany({ where: { vendaId: pr.vendaId! }, data: { etapa: "CANCELADO", erro: null } });
      await marcar("CANCELADA", `Venda nº ${pr.vendaNumero} cancelada`);
      return { modo: "CANCELAR" as const, vendaNumero: pr.vendaNumero! };
    }
    const v = await prisma.venda.findUniqueOrThrow({ where: { id: pr.vendaId! }, include: { itens: true } });
    const dev = await registrarDevolucao({
      vendaId: v.id, tipo: "DEVOLUCAO", itens: v.itens.map((i) => ({ vendaItemId: i.id, quantidade: Number(i.quantidade) })),
      observacao: `Devolução ${c.externoId} da Shopee (pedido ${pr.pedido})`,
    }, usuario as Parameters<typeof registrarDevolucao>[1]);
    const conta = r.contaBancariaId ?? (await prisma.lancamento.findFirst({ where: { origemTipo: "VENDA", origemId: v.id, tipo: "RECEBER", contaBancariaId: { not: null } }, select: { contaBancariaId: true } }))?.contaBancariaId ?? null;
    const l = await prisma.lancamento.findFirst({ where: { origemTipo: "DEVOLUCAO", origemId: dev.id, tipo: "PAGAR", pagoEm: null } });
    if (l) {
      const tarifa = Math.min(pr.tarifa, Number(l.valor));
      await prisma.lancamento.update({
        where: { id: l.id },
        data: { pagoEm: diaSP(new Date()), contaBancariaId: conta, desconto: new Prisma.Decimal(tarifa.toFixed(2)), valorPago: new Prisma.Decimal((Number(l.valor) - tarifa).toFixed(2)), observacao: `Estorno do pedido ${pr.pedido} na Shopee${tarifa ? "; desconto = tarifas devolvidas pela Shopee" : ""}` },
      });
    }
    await historicoShopee(v.id, `Devolução ${c.externoId} da Shopee: devolução nº ${dev.numero} lançada e estorno de ${reais(pr.total - Math.min(pr.tarifa, pr.total))} na conta da Shopee (confirmado por ${usuario.nome})`);
    await prisma.pedidoMarketplace.updateMany({ where: { vendaId: v.id }, data: { erro: null } });
    await marcar("DEVOLVIDA", `Devolução nº ${dev.numero} da venda nº ${pr.vendaNumero}`);
    return { modo: "DEVOLVER" as const, vendaNumero: pr.vendaNumero!, devolucao: dev.numero };
  });
}

/** Aceita o pedido de devolução/reembolso na Shopee (só depois da confirmação na tela). */
export async function aceitarDevolucaoShopee(reclamacaoId: string, usuarioNome: string, deps: DepsShopee = {}) {
  const c = await prisma.reclamacaoMarketplace.findUniqueOrThrow({ where: { id: reclamacaoId } });
  if (c.canal !== CANAL_SHOPEE) throw new ShopeeError("Esta devolução não é da Shopee");
  if (c.status !== "opened") throw new ShopeeError(`A devolução já está "${STATUS_DEVOLUCAO_SHOPEE[c.etapa] ?? c.etapa}" na Shopee`);
  const sh = await ClienteShopee.criar(deps);
  await sh.post("/api/v2/returns/confirm", { return_sn: c.externoId });
  await prisma.reclamacaoMarketplace.update({ where: { id: c.id }, data: { etapa: "ACCEPTED", status: "closed", beneficiado: "complainant", acaoObs: `Aceita na Shopee por ${usuarioNome}` } });
}

export async function dispensarDevolucaoShopee(reclamacaoId: string, usuarioNome: string, obs: string) {
  await prisma.reclamacaoMarketplace.update({ where: { id: reclamacaoId }, data: { acao: "DISPENSADA", acaoEm: new Date(), acaoPor: usuarioNome, acaoObs: obs.trim() || "Sem devolução no MXERP" } });
}

// ---------- tudo junto + avisos

export type ResumoAtendimentoShopee = { avaliacoes: number; mensagens: number; devolucoes: number; avisos: number; chat: string | null; erros: string[] };

export async function sincronizarAtendimentoShopee(deps: DepsAtendimentoShopee = {}): Promise<ResumoAtendimentoShopee | { ignorado: string }> {
  const r = await integracaoShopee();
  if (!r?.refreshTokenCifrado || !r.ativo) return { ignorado: "Shopee não conectada" };
  return naLoja(r.empresaId, async () => {
    const sh = await ClienteShopee.criar(deps);
    const res: ResumoAtendimentoShopee = { avaliacoes: 0, mensagens: 0, devolucoes: 0, avisos: 0, chat: null, erros: [] };
    const tentar = async (nome: string, fn: () => Promise<number>) => { try { return await fn(); } catch (e) { res.erros.push(`${nome}: ${e instanceof Error ? e.message : String(e)}`); return 0; } };
    res.avaliacoes = await tentar("avaliações", () => sincronizarAvaliacoesShopee(sh));
    res.mensagens = await tentar("chat", async () => {
      const x = await sincronizarChatShopee(sh);
      if (typeof x === "number") return x;
      res.chat = x.semPermissao;
      return 0;
    });
    res.devolucoes = await tentar("devoluções", () => sincronizarDevolucoesShopee(sh, deps.agora));
    await prisma.integracaoMarketplace.update({ where: { id: CANAL_SHOPEE }, data: { ultimoAtendimentoEm: new Date() } });
    if (r.avisoAtendimento && r.avisoNumeros.length) res.avisos = await avisarNovidades(deps);
    return res;
  });
}

/** Um aviso só com o que ainda não foi avisado: avaliações sem resposta, chat e devoluções. */
async function avisarNovidades(deps: DepsAtendimentoShopee) {
  const desde = new Date(Date.now() - 7 * 86400_000);
  const [avaliacoes, pedidos, devolucoes] = await Promise.all([
    prisma.perguntaMarketplace.findMany({ where: { canal: CANAL_SHOPEE, status: "UNANSWERED", avisadoEm: null, dataPergunta: { gte: desde } }, orderBy: { dataPergunta: "asc" }, take: 10 }),
    prisma.pedidoMarketplace.findMany({ where: { canal: CANAL_SHOPEE, mensagensNaoLidas: { gt: 0 }, mensagemAvisadaEm: null }, take: 10 }),
    prisma.reclamacaoMarketplace.findMany({ where: { canal: CANAL_SHOPEE, avisadoEm: null, acao: "PENDENTE", OR: [{ status: "opened" }, { beneficiado: { contains: "complainant" } }] }, take: 10 }),
  ]);
  if (!avaliacoes.length && !pedidos.length && !devolucoes.length) return 0;
  const titulos = new Map((await prisma.anuncioMarketplace.findMany({ where: { canal: CANAL_SHOPEE, anuncioId: { in: avaliacoes.map((p) => p.anuncioId) } }, select: { anuncioId: true, titulo: true } })).map((a) => [a.anuncioId, a.titulo]));
  const linhas = ["*Shopee*"];
  if (avaliacoes.length) linhas.push("", `*${avaliacoes.length} avaliação(ões) nova(s):*`, ...avaliacoes.map((p) => `• ${"★".repeat(p.nota ?? 0)}${"☆".repeat(5 - (p.nota ?? 0))} ${curto(titulos.get(p.anuncioId) ?? p.anuncioId, 40)}${p.texto ? `: "${curto(p.texto, 120)}"` : ""}`));
  if (pedidos.length) linhas.push("", `*Mensagem de comprador em ${pedidos.length} pedido(s):*`, ...pedidos.map((p) => `• pedido ${p.externoId}${p.compradorNome ? ` (${p.compradorNome})` : ""}: ${p.mensagensNaoLidas} não lida(s)`));
  if (devolucoes.length) linhas.push("", `*${devolucoes.length} devolução(ões):*`, ...devolucoes.map((c) => `• pedido ${c.pedidoExterno ?? "?"}: ${motivoDevolucaoShopee(c.motivo)} · ${STATUS_DEVOLUCAO_SHOPEE[c.etapa] ?? c.etapa}${reembolsoShopee(c) ? ": confirme a devolução no MXERP" : ""}`));
  linhas.push("", "Veja em Vendas › Marketplaces › Atendimento da Shopee.");
  const n = await avisarShopee(linhas.join("\n"), deps);
  if (!n) return 0;
  const agora = new Date();
  await prisma.perguntaMarketplace.updateMany({ where: { id: { in: avaliacoes.map((p) => p.id) } }, data: { avisadoEm: agora } });
  await prisma.pedidoMarketplace.updateMany({ where: { id: { in: pedidos.map((p) => p.id) } }, data: { mensagemAvisadaEm: agora } });
  await prisma.reclamacaoMarketplace.updateMany({ where: { id: { in: devolucoes.map((c) => c.id) } }, data: { avisadoEm: agora } });
  return n;
}
