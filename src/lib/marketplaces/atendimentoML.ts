import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { naLoja } from "@/lib/empresa/loja";
import { diaSP } from "@/lib/datas";
import { alterarSituacaoPedido, registrarDevolucao } from "@/lib/vendas/pedidos";
import { enviarWhatsapp, type TransporteWhatsapp } from "@/lib/whatsapp/mxchat";
import { ClienteML, MercadoLivreError, USUARIO_ML, historicoML, integracaoML, type DepsML, type PedidoML } from "./mercadolivre";
import { CANAL_ML } from "./tipos";

/**
 * Atendimento do Mercado Livre dentro do MXERP:
 *  - perguntas dos compradores nos anúncios (responder daqui);
 *  - mensagens pós-venda de cada pedido (ler e responder daqui);
 *  - reclamações e devoluções: o MXERP mostra o que o Mercado Livre decidiu e PROPÕE a devolução da venda e o estorno;
 *    nada é lançado sem alguém confirmar na tela (previaDevolucao → devolverReclamacao).
 * O que chega de novo avisa no WhatsApp (MXChat) os números da configuração, uma vez só.
 * Roda de hora em hora junto com os pedidos, nas notificações (questions, messages, claims) e no botão "Atualizar".
 */

export type DepsAtendimento = DepsML & { whatsapp?: TransporteWhatsapp };

const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const curto = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Manda o aviso para os números da configuração. Falha de WhatsApp não derruba a sincronização. */
export async function avisarML(texto: string, deps: { whatsapp?: TransporteWhatsapp } = {}) {
  const r = await integracaoML();
  if (!r?.avisoNumeros.length) return 0;
  let n = 0;
  for (const numero of r.avisoNumeros) {
    try { await enviarWhatsapp({ numero, texto, entidade: "MERCADO_LIVRE", automatica: true }, { transporte: deps.whatsapp }); n++; } catch { /* fica no histórico do WhatsApp */ }
  }
  return n;
}

// ---------- perguntas

type PerguntaML = { id: number | string; item_id: string; text?: string; status: string; date_created: string; from?: { id?: number | string }; answer?: { text?: string; date_created?: string } | null };

async function gravarPergunta(q: PerguntaML) {
  const chave = { canal_externoId: { canal: CANAL_ML, externoId: String(q.id) } };
  const dados = {
    anuncioId: q.item_id, texto: q.text ?? "", status: q.status.toUpperCase(), dataPergunta: new Date(q.date_created), compradorId: q.from?.id != null ? String(q.from.id) : null,
    ...(q.answer?.text ? { resposta: q.answer.text, respondidaEm: q.answer.date_created ? new Date(q.answer.date_created) : new Date() } : {}),
  };
  return prisma.perguntaMarketplace.upsert({ where: chave, create: { canal: CANAL_ML, externoId: String(q.id), ...dados }, update: dados });
}

export async function sincronizarPerguntasML(ml: ClienteML) {
  const q = new URLSearchParams({ seller_id: ml.contaId ?? "", api_version: "4", status: "UNANSWERED", sort_fields: "date_created", sort_types: "DESC", limit: "50" });
  const r = await ml.get<{ questions?: PerguntaML[] }>(`/questions/search?${q}`);
  const vistas = new Set<string>();
  for (const p of r.questions ?? []) { vistas.add(String(p.id)); await gravarPergunta(p); }
  // as que estavam sem resposta e sumiram da busca foram respondidas (ou apagadas) lá no Mercado Livre
  const pendentes = await prisma.perguntaMarketplace.findMany({ where: { canal: CANAL_ML, status: "UNANSWERED" }, select: { id: true, externoId: true } });
  for (const p of pendentes.filter((x) => !vistas.has(x.externoId)).slice(0, 30)) {
    const d = await ml.chamar(`/questions/${p.externoId}?api_version=4`);
    if (d.status === 200) await gravarPergunta(JSON.parse(d.corpo) as PerguntaML);
    else if (d.status === 404) await prisma.perguntaMarketplace.update({ where: { id: p.id }, data: { status: "DELETED" } });
  }
  return vistas.size;
}

export async function responderPerguntaML(id: string, texto: string, usuarioNome: string, deps: DepsML = {}) {
  const p = await prisma.perguntaMarketplace.findUniqueOrThrow({ where: { id } });
  const t = texto.trim();
  if (!t) throw new MercadoLivreError("Escreva a resposta");
  if (t.length > 2000) throw new MercadoLivreError("A resposta passa de 2.000 caracteres");
  const ml = await ClienteML.criar(deps);
  await ml.enviarOk("POST", "/answers", { question_id: Number(p.externoId), text: t });
  await prisma.perguntaMarketplace.update({ where: { id }, data: { status: "ANSWERED", resposta: t, respondidaEm: new Date(), respondidaPor: usuarioNome } });
}

// ---------- mensagens pós-venda

type MensagemML = { id?: string; from?: { user_id?: number | string }; to?: { user_id?: number | string }; text?: string | { plain?: string }; message_date?: { created?: string; received?: string }; status?: string };
export type Conversa = { bloqueada: string | null; mensagens: { id: string; minha: boolean; texto: string; quando: Date | null }[] };

const pacoteDo = (p: { pacoteId: string | null; externoId: string }) => p.pacoteId || p.externoId;

/** Conta as mensagens não lidas de cada pedido (o Mercado Livre devolve por "pack": carrinho ou o próprio pedido). */
export async function sincronizarMensagensML(ml: ClienteML) {
  const r = await ml.chamar("/messages/unread?role=seller&tag=post_sale");
  if (r.status !== 200) return 0;
  const lista = ((JSON.parse(r.corpo) as { results?: { resource?: string; count?: number }[] }).results ?? [])
    .map((x) => ({ pack: /\/packs\/(\d+)/.exec(x.resource ?? "")?.[1] ?? null, n: Number(x.count ?? 0) })).filter((x) => x.pack && x.n > 0);
  const comMsg = new Set<string>();
  for (const x of lista) {
    const pedidos = await prisma.pedidoMarketplace.findMany({ where: { canal: CANAL_ML, OR: [{ pacoteId: x.pack }, { externoId: x.pack! }] }, select: { id: true, mensagensNaoLidas: true } });
    for (const p of pedidos) {
      comMsg.add(p.id);
      if (p.mensagensNaoLidas !== x.n) await prisma.pedidoMarketplace.update({ where: { id: p.id }, data: { mensagensNaoLidas: x.n, mensagemEm: new Date(), ...(x.n > p.mensagensNaoLidas ? { mensagemAvisadaEm: null } : {}) } });
    }
  }
  await prisma.pedidoMarketplace.updateMany({ where: { canal: CANAL_ML, mensagensNaoLidas: { gt: 0 }, id: { notIn: [...comMsg] } }, data: { mensagensNaoLidas: 0 } });
  return lista.length;
}

/** Conversa do pedido, da mais antiga para a mais nova. Abrir a conversa marca como lida no Mercado Livre. */
export async function conversaML(pedidoId: string, deps: DepsML = {}): Promise<Conversa> {
  const p = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { id: pedidoId } });
  const ml = await ClienteML.criar(deps);
  const r = await ml.get<{ messages?: MensagemML[]; conversation_status?: { status?: string; substatus?: string | null } }>(`/messages/packs/${pacoteDo(p)}/sellers/${ml.contaId}?tag=post_sale&mark_as_read=true&limit=50`);
  if (p.mensagensNaoLidas) await prisma.pedidoMarketplace.update({ where: { id: p.id }, data: { mensagensNaoLidas: 0 } });
  const motivos: Record<string, string> = {
    blocked_by_time: "o prazo para conversar acabou", blocked_by_buyer: "o comprador bloqueou as mensagens", blocked_by_mediation: "há uma reclamação em mediação (responda na reclamação)",
    bloqued_by_mediation: "há uma reclamação em mediação (responda na reclamação)", blocked_by_fulfillment: "pedido Full ainda não entregue",
  };
  const st = r.conversation_status;
  return {
    bloqueada: st?.status === "blocked" ? motivos[st.substatus ?? ""] ?? "conversa bloqueada pelo Mercado Livre" : null,
    mensagens: (r.messages ?? []).map((m, i) => ({
      id: m.id ?? String(i), minha: String(m.from?.user_id ?? "") === ml.contaId, texto: typeof m.text === "string" ? m.text : m.text?.plain ?? "",
      quando: m.message_date?.created || m.message_date?.received ? new Date((m.message_date.created ?? m.message_date.received)!) : null,
    })).sort((a, b) => (a.quando?.getTime() ?? 0) - (b.quando?.getTime() ?? 0)),
  };
}

export async function enviarMensagemML(pedidoId: string, texto: string, usuarioNome: string, deps: DepsML = {}) {
  const p = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { id: pedidoId } });
  const t = texto.trim();
  if (!t) throw new MercadoLivreError("Escreva a mensagem");
  if (t.length > 350) throw new MercadoLivreError("A mensagem pós-venda do Mercado Livre aceita até 350 caracteres");
  const comprador = (p.dados as unknown as PedidoML).buyer?.id;
  if (comprador == null) throw new MercadoLivreError("O pedido não tem o comprador gravado: sincronize os pedidos e tente de novo");
  const ml = await ClienteML.criar(deps);
  await ml.enviarOk("POST", `/messages/packs/${pacoteDo(p)}/sellers/${ml.contaId}?tag=post_sale`, { from: { user_id: Number(ml.contaId) }, to: { user_id: Number(comprador) }, text: t });
  if (p.vendaId) await prisma.vendaHistorico.create({ data: { vendaId: p.vendaId, usuarioNome, descricao: `Mensagem enviada ao comprador pelo Mercado Livre: "${curto(t, 200)}"` } });
}

// ---------- reclamações e devoluções

type ReclamacaoML = {
  id: number | string; type?: string; stage?: string; status: string; resource?: string; resource_id?: number | string; reason_id?: string;
  resolution?: { reason?: string; benefited?: string[] | string; decision?: string[] | string } | null; date_created: string; last_updated?: string;
};

export const MOTIVOS_RECLAMACAO: Record<string, string> = { PDD: "Produto diferente ou com defeito", PNR: "Produto não recebido", CS: "Compra cancelada" };
/** O motivo vem como "PDD9939", "PNR3430"…: o que diz o tipo são as letras do começo. */
export const motivoReclamacao = (m: string | null) => (m ? MOTIVOS_RECLAMACAO[/^[A-Z]+/.exec(m.toUpperCase())?.[0] ?? ""] ?? m : "—");

async function gravarReclamacao(c: ReclamacaoML) {
  const b = c.resolution?.benefited ?? c.resolution?.decision;
  const beneficiado = Array.isArray(b) ? b.join(",") : b ?? null;
  const dados = {
    pedidoExterno: c.resource === "order" && c.resource_id != null ? String(c.resource_id) : null, tipo: c.type ?? "mediations", etapa: c.stage ?? "claim", status: c.status,
    motivo: c.reason_id ?? null, resolucao: c.resolution?.reason ?? null, beneficiado, abertaEm: new Date(c.date_created), atualizadaEm: new Date(c.last_updated ?? c.date_created),
    dados: c as unknown as Prisma.InputJsonValue,
  };
  const chave = { canal_externoId: { canal: CANAL_ML, externoId: String(c.id) } };
  const antes = await prisma.reclamacaoMarketplace.findUnique({ where: chave, select: { status: true } });
  // fechou com reembolso ao comprador: avisa de novo (agora há uma devolução para confirmar)
  const reavisar = antes?.status === "opened" && c.status === "closed" && !!beneficiado?.includes("complainant");
  return prisma.reclamacaoMarketplace.upsert({ where: chave, create: { canal: CANAL_ML, externoId: String(c.id), ...dados }, update: { ...dados, ...(reavisar ? { avisadoEm: null } : {}) } });
}

export async function sincronizarReclamacoesML(ml: ClienteML) {
  let n = 0;
  for (const filtro of ["status=opened", "status=closed"]) {
    const r = await ml.chamar(`/post-purchase/v1/claims/search?${filtro}&sort=last_updated:desc&limit=50`);
    if (r.status !== 200) continue;
    for (const c of (JSON.parse(r.corpo) as { data?: ReclamacaoML[] }).data ?? []) { await gravarReclamacao(c); n++; }
  }
  return n;
}

/** O Mercado Livre decidiu a favor do comprador (reembolso): é quando o MXERP propõe a devolução da venda. */
export const reembolsoConfirmado = (c: { status: string; beneficiado: string | null }) => c.status === "closed" && !!c.beneficiado?.includes("complainant");

export type PreviaDevolucao = {
  pode: boolean; motivo?: string; modo?: "CANCELAR" | "DEVOLVER"; vendaId?: string; vendaNumero?: number; pedido?: string;
  itens: { nome: string; quantidade: number }[]; total: number; liquido: number; tarifa: number; passos: string[];
};

/** O que a confirmação vai fazer, em palavras: nada é lançado aqui. */
export async function previaDevolucao(reclamacaoId: string): Promise<PreviaDevolucao> {
  const c = await prisma.reclamacaoMarketplace.findUniqueOrThrow({ where: { id: reclamacaoId } });
  const vazio = { itens: [], total: 0, liquido: 0, tarifa: 0, passos: [] };
  if (c.acao !== "PENDENTE") return { pode: false, motivo: "Esta reclamação já foi tratada", ...vazio };
  const p = c.pedidoExterno ? await prisma.pedidoMarketplace.findUnique({ where: { canal_externoId: { canal: CANAL_ML, externoId: c.pedidoExterno } } }) : null;
  if (!p?.vendaId) return { pode: false, motivo: "O pedido desta reclamação não virou venda no MXERP: não há o que devolver", ...vazio };
  const v = await prisma.venda.findUniqueOrThrow({ where: { id: p.vendaId }, include: { itens: { include: { produto: { select: { nome: true } } } }, devolucoes: { select: { id: true } } } });
  const itens = v.itens.map((i) => ({ nome: i.produto?.nome ?? i.descricao ?? "Produto", quantidade: Number(i.quantidade) }));
  const base = { vendaId: v.id, vendaNumero: v.numero, pedido: p.externoId, itens, total: Number(v.total), liquido: Number(p.liquido ?? 0), tarifa: Number(p.tarifa ?? 0) };
  if (v.situacao === "CANCELADA") return { pode: false, motivo: `A venda nº ${v.numero} já está cancelada`, ...base, passos: [] };
  if (v.devolucoes.length) return { pode: false, motivo: `A venda nº ${v.numero} já tem devolução lançada`, ...base, passos: [] };
  if (p.etapa !== "LIBERADO") {
    return {
      pode: true, modo: "CANCELAR", ...base,
      passos: [`Cancelar a venda nº ${v.numero} (o dinheiro ainda não tinha sido liberado pelo Mercado Pago)`, "Devolver os produtos ao estoque", "Apagar a conta a receber em aberto"],
    };
  }
  return {
    pode: true, modo: "DEVOLVER", ...base,
    passos: [
      `Lançar a devolução da venda nº ${v.numero}: os produtos voltam ao estoque`,
      `Lançar o estorno de ${reais(base.liquido || base.total)} como pago na conta do Mercado Pago, hoje (${reais(base.total)} devolvidos ao comprador${base.tarifa ? ` menos ${reais(base.tarifa)} de tarifas que o Mercado Livre devolve` : ""})`,
      "Confira depois o valor no extrato do Mercado Pago",
    ],
  };
}

/** Confirmação da tela: cancela a venda (dinheiro não liberado) ou lança a devolução com o estorno pago no Mercado Pago. */
export async function devolverReclamacao(reclamacaoId: string, usuario: { id: string; nome: string }) {
  const c = await prisma.reclamacaoMarketplace.findUniqueOrThrow({ where: { id: reclamacaoId } });
  const pr = await previaDevolucao(reclamacaoId);
  if (!pr.pode || !pr.vendaId) throw new MercadoLivreError(pr.motivo ?? "Não é possível devolver esta venda");
  const r = (await integracaoML())!;
  const marcar = (acao: string, obs: string) => prisma.reclamacaoMarketplace.update({ where: { id: c.id }, data: { acao, acaoEm: new Date(), acaoPor: usuario.nome, acaoObs: obs } });
  return naLoja(r.empresaId, async () => {
    if (pr.modo === "CANCELAR") {
      const cancel = await prisma.situacaoVendaConfig.findFirst({ where: { estoque: "NAO", financeiro: false }, orderBy: { ordem: "asc" } });
      if (!cancel) throw new MercadoLivreError("Cadastre uma situação de venda de cancelamento (não lança estoque nem financeiro)");
      await alterarSituacaoPedido(pr.vendaId!, cancel.id, usuario, { observacao: `Reclamação ${c.externoId} do Mercado Livre: reembolso ao comprador, venda cancelada` });
      await prisma.pedidoMarketplace.updateMany({ where: { vendaId: pr.vendaId! }, data: { etapa: "CANCELADO", erro: null } });
      await marcar("CANCELADA", `Venda nº ${pr.vendaNumero} cancelada`);
      return { modo: "CANCELAR" as const, vendaNumero: pr.vendaNumero! };
    }
    const v = await prisma.venda.findUniqueOrThrow({ where: { id: pr.vendaId! }, include: { itens: true } });
    const dev = await registrarDevolucao({
      vendaId: v.id, tipo: "DEVOLUCAO", itens: v.itens.map((i) => ({ vendaItemId: i.id, quantidade: Number(i.quantidade) })),
      observacao: `Reclamação ${c.externoId} do Mercado Livre (pedido ${pr.pedido})`,
    }, usuario as Parameters<typeof registrarDevolucao>[1]);
    // estorno: sai do saldo do Mercado Pago o líquido (o Mercado Livre devolve as tarifas)
    const conta = r.contaBancariaId ?? (await prisma.lancamento.findFirst({ where: { origemTipo: "VENDA", origemId: v.id, tipo: "RECEBER", contaBancariaId: { not: null } }, select: { contaBancariaId: true } }))?.contaBancariaId ?? null;
    const hoje = diaSP(new Date());
    const l = await prisma.lancamento.findFirst({ where: { origemTipo: "DEVOLUCAO", origemId: dev.id, tipo: "PAGAR", pagoEm: null } });
    if (l) {
      const tarifa = Math.min(pr.tarifa, Number(l.valor));
      await prisma.lancamento.update({
        where: { id: l.id },
        data: { pagoEm: hoje, contaBancariaId: conta, desconto: new Prisma.Decimal(tarifa.toFixed(2)), valorPago: new Prisma.Decimal((Number(l.valor) - tarifa).toFixed(2)), observacao: `Estorno do pedido ${pr.pedido} no Mercado Pago${tarifa ? `; desconto = tarifas devolvidas pelo Mercado Livre` : ""}` },
      });
    }
    await historicoML(v.id, `Reclamação ${c.externoId} do Mercado Livre: devolução nº ${dev.numero} lançada e estorno de ${reais(pr.total - Math.min(pr.tarifa, pr.total))} no Mercado Pago (confirmado por ${usuario.nome})`);
    await prisma.pedidoMarketplace.updateMany({ where: { vendaId: v.id }, data: { erro: null } });
    await marcar("DEVOLVIDA", `Devolução nº ${dev.numero} da venda nº ${pr.vendaNumero}`);
    return { modo: "DEVOLVER" as const, vendaNumero: pr.vendaNumero!, devolucao: dev.numero };
  });
}

export async function dispensarReclamacao(reclamacaoId: string, usuarioNome: string, obs: string) {
  await prisma.reclamacaoMarketplace.update({ where: { id: reclamacaoId }, data: { acao: "DISPENSADA", acaoEm: new Date(), acaoPor: usuarioNome, acaoObs: obs.trim() || "Sem devolução no MXERP" } });
}

// ---------- tudo junto + avisos

export type ResumoAtendimento = { perguntas: number; mensagens: number; reclamacoes: number; avisos: number; erros: string[] };

export async function sincronizarAtendimentoML(deps: DepsAtendimento = {}): Promise<ResumoAtendimento | { ignorado: string }> {
  const r = await integracaoML();
  if (!r?.refreshTokenCifrado || !r.ativo) return { ignorado: "Mercado Livre não conectado" };
  return naLoja(r.empresaId, async () => {
    const ml = await ClienteML.criar(deps);
    const res: ResumoAtendimento = { perguntas: 0, mensagens: 0, reclamacoes: 0, avisos: 0, erros: [] };
    const tentar = async (nome: string, fn: () => Promise<number>) => { try { return await fn(); } catch (e) { res.erros.push(`${nome}: ${e instanceof Error ? e.message : String(e)}`); return 0; } };
    res.perguntas = await tentar("perguntas", () => sincronizarPerguntasML(ml));
    res.mensagens = await tentar("mensagens", () => sincronizarMensagensML(ml));
    res.reclamacoes = await tentar("reclamações", () => sincronizarReclamacoesML(ml));
    await prisma.integracaoMarketplace.update({ where: { id: CANAL_ML }, data: { ultimoAtendimentoEm: new Date() } });
    if (r.avisoAtendimento && r.avisoNumeros.length) res.avisos = await avisarNovidades(deps);
    return res;
  });
}

/** Um aviso só com o que ainda não foi avisado: perguntas, mensagens e reclamações novas. */
async function avisarNovidades(deps: DepsAtendimento) {
  const [perguntas, pedidos, reclamacoes] = await Promise.all([
    prisma.perguntaMarketplace.findMany({ where: { canal: CANAL_ML, status: "UNANSWERED", avisadoEm: null }, orderBy: { dataPergunta: "asc" }, take: 10 }),
    prisma.pedidoMarketplace.findMany({ where: { canal: CANAL_ML, mensagensNaoLidas: { gt: 0 }, mensagemAvisadaEm: null }, take: 10 }),
    prisma.reclamacaoMarketplace.findMany({ where: { canal: CANAL_ML, avisadoEm: null, OR: [{ status: "opened" }, { status: "closed", beneficiado: { contains: "complainant" }, acao: "PENDENTE" }] }, take: 10 }),
  ]);
  if (!perguntas.length && !pedidos.length && !reclamacoes.length) return 0;
  const titulos = new Map((await prisma.anuncioMarketplace.findMany({ where: { canal: CANAL_ML, anuncioId: { in: perguntas.map((p) => p.anuncioId) } }, select: { anuncioId: true, titulo: true } })).map((a) => [a.anuncioId, a.titulo]));
  const linhas = ["*Mercado Livre*"];
  if (perguntas.length) linhas.push("", `*${perguntas.length} pergunta(s) nova(s):*`, ...perguntas.map((p) => `• ${curto(titulos.get(p.anuncioId) ?? p.anuncioId, 40)}: "${curto(p.texto, 120)}"`));
  if (pedidos.length) linhas.push("", `*Mensagem de comprador em ${pedidos.length} pedido(s):*`, ...pedidos.map((p) => `• pedido ${p.externoId}${p.compradorNome ? ` (${p.compradorNome})` : ""}: ${p.mensagensNaoLidas} não lida(s)`));
  if (reclamacoes.length) linhas.push("", `*${reclamacoes.length} reclamação(ões):*`, ...reclamacoes.map((c) => `• pedido ${c.pedidoExterno ?? "?"}: ${motivoReclamacao(c.motivo)}${reembolsoConfirmado(c) ? ": reembolso ao comprador decidido, confirme a devolução no MXERP" : ""}`));
  linhas.push("", "Responda em Vendas › Marketplaces › Atendimento.");
  const n = await avisarML(linhas.join("\n"), deps);
  if (!n) return 0;
  const agora = new Date();
  await prisma.perguntaMarketplace.updateMany({ where: { id: { in: perguntas.map((p) => p.id) } }, data: { avisadoEm: agora } });
  await prisma.pedidoMarketplace.updateMany({ where: { id: { in: pedidos.map((p) => p.id) } }, data: { mensagemAvisadaEm: agora } });
  await prisma.reclamacaoMarketplace.updateMany({ where: { id: { in: reclamacoes.map((c) => c.id) } }, data: { avisadoEm: agora } });
  return n;
}

export { USUARIO_ML };
