import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { naLoja } from "@/lib/empresa/loja";
import { diaSP } from "@/lib/datas";
import { alterarSituacaoPedido, registrarDevolucao } from "@/lib/vendas/pedidos";
import { enviarWhatsapp, type TransporteWhatsapp } from "@/lib/whatsapp/mxchat";
import { MarketplaceError, type DepsMotor, type DevolucaoNorm } from "./adaptador";
import { doCanal, noCanal, statusDevolucao, type CanalMotor } from "./canais";
import { conexao, dadosPedido, historico, info, integracao } from "./motor";
import { adaptador } from "./registro";

/**
 * Atendimento dos canais do motor:
 *  - chat com o comprador (onde a API deixa): conversas não lidas marcadas no pedido e responder daqui;
 *  - avaliações ou perguntas dos anúncios (onde a API deixa): ver e responder;
 *  - devoluções e cancelamentos pedidos pelo comprador: o MXERP mostra o que o marketplace decidiu e PROPÕE a
 *    devolução da venda e o estorno. Nada é lançado (nem aceito no marketplace) sem alguém confirmar na tela.
 * O que chega de novo avisa no WhatsApp (MXChat) os números da configuração, uma vez só.
 */

export type DepsAtendimento = DepsMotor & { whatsapp?: TransporteWhatsapp };

const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const curto = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Manda o aviso para os números da configuração. Falha de WhatsApp não derruba a sincronização. */
export async function avisar(canal: CanalMotor, texto: string, deps: { whatsapp?: TransporteWhatsapp } = {}) {
  const r = await integracao(canal);
  if (!r?.avisoNumeros.length) return 0;
  let n = 0;
  for (const numero of r.avisoNumeros) {
    try { await enviarWhatsapp({ numero, texto, entidade: canal, automatica: true }, { transporte: deps.whatsapp }); n++; } catch { /* fica no histórico do WhatsApp */ }
  }
  return n;
}

// ---------- chat

/** Conversas não lidas → marca nos pedidos do comprador. Sem permissão de chat no app, devolve o aviso. */
async function sincronizarChat(canal: CanalMotor, deps: DepsMotor): Promise<number | { semPermissao: string }> {
  const ad = adaptador(canal);
  if (!ad.conversas) return 0;
  const x = await ad.conversas(await conexao(canal, deps));
  if (!Array.isArray(x)) return x;
  const comMsg = new Set<string>();
  for (const c of x.filter((y) => y.naoLidas > 0)) {
    const p = await prisma.pedidoMarketplace.findFirst({ where: { canal, dados: { path: ["compradorId"], equals: c.compradorId } }, orderBy: { dataPedido: "desc" }, select: { id: true, mensagensNaoLidas: true } });
    if (!p) continue;
    comMsg.add(p.id);
    if (p.mensagensNaoLidas !== c.naoLidas) await prisma.pedidoMarketplace.update({ where: { id: p.id }, data: { mensagensNaoLidas: c.naoLidas, mensagemEm: new Date(), mensagemAvisadaEm: null } });
  }
  await prisma.pedidoMarketplace.updateMany({ where: { canal, mensagensNaoLidas: { gt: 0 }, id: { notIn: [...comMsg] } }, data: { mensagensNaoLidas: 0 } });
  return comMsg.size;
}

/** Mensagem para o comprador de um pedido, pelo chat do marketplace. */
export async function enviarMensagem(pedidoId: string, texto: string, deps: DepsMotor = {}) {
  const p = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { id: pedidoId } });
  const canal = p.canal as CanalMotor;
  const ad = adaptador(canal);
  if (!ad?.enviarMensagem) throw new MarketplaceError("Este marketplace não deixa mandar mensagem pela API");
  const t = texto.trim();
  if (!t) throw new MarketplaceError("Escreva a mensagem");
  const comprador = dadosPedido(p.dados).compradorId;
  if (!comprador) throw new MarketplaceError("O pedido não tem o comprador: abra o chat na central do vendedor");
  await ad.enviarMensagem(await conexao(canal, deps), comprador, t);
  await prisma.pedidoMarketplace.update({ where: { id: p.id }, data: { mensagensNaoLidas: 0 } });
  if (p.vendaId) await historico(canal, p.vendaId, `Mensagem enviada ao comprador ${noCanal(info(canal))}: "${curto(t, 200)}"`);
}

// ---------- avaliações

async function sincronizarAvaliacoes(canal: CanalMotor, deps: DepsMotor) {
  const ad = adaptador(canal);
  if (!ad.avaliacoes) return 0;
  let n = 0;
  for (const c of await ad.avaliacoes(await conexao(canal, deps))) {
    const dados = {
      anuncioId: c.anuncioId, texto: c.texto, status: c.resposta ? "ANSWERED" : "UNANSWERED", dataPergunta: c.data, compradorId: c.comprador, nota: c.nota, pedidoExterno: c.pedido,
      ...(c.resposta ? { resposta: c.resposta } : {}),
    };
    const chave = { canal_externoId: { canal, externoId: c.externoId } };
    const antes = await prisma.perguntaMarketplace.findUnique({ where: chave, select: { respondidaEm: true } });
    await prisma.perguntaMarketplace.upsert({
      where: chave, create: { canal, externoId: c.externoId, ...dados, ...(c.resposta ? { respondidaEm: new Date() } : {}) },
      update: { ...dados, ...(c.resposta && !antes?.respondidaEm ? { respondidaEm: new Date() } : {}) },
    });
    n++;
  }
  return n;
}

export async function responderAvaliacao(id: string, texto: string, usuarioNome: string, deps: DepsMotor = {}) {
  const q = await prisma.perguntaMarketplace.findUniqueOrThrow({ where: { id } });
  const canal = q.canal as CanalMotor;
  const ad = adaptador(canal);
  if (!ad?.responderAvaliacao) throw new MarketplaceError("Este marketplace não deixa responder avaliação pela API");
  const t = texto.trim();
  if (!t) throw new MarketplaceError("Escreva a resposta");
  await ad.responderAvaliacao(await conexao(canal, deps), q.externoId, t);
  await prisma.perguntaMarketplace.update({ where: { id }, data: { status: "ANSWERED", resposta: t, respondidaEm: new Date(), respondidaPor: usuarioNome } });
}

// ---------- devoluções

async function gravarDevolucao(canal: CanalMotor, c: DevolucaoNorm) {
  const dados = {
    pedidoExterno: c.pedidoExterno, tipo: c.tipo, etapa: c.situacao, status: c.aberta ? "opened" : "closed", motivo: c.motivo, resolucao: c.detalhe,
    beneficiado: c.reembolsada ? "complainant" : null, abertaEm: c.abertaEm, atualizadaEm: c.atualizadaEm,
    dados: { valor: c.valor, original: c.dados } as unknown as Prisma.InputJsonValue,
  };
  const chave = { canal_externoId: { canal, externoId: c.externoId } };
  const antes = await prisma.reclamacaoMarketplace.findUnique({ where: chave, select: { beneficiado: true } });
  // virou reembolso: avisa de novo (agora há uma devolução para confirmar)
  const reavisar = !!antes && !antes.beneficiado && dados.beneficiado === "complainant";
  return prisma.reclamacaoMarketplace.upsert({ where: chave, create: { canal, externoId: c.externoId, ...dados }, update: { ...dados, ...(reavisar ? { avisadoEm: null } : {}) } });
}

async function sincronizarDevolucoes(canal: CanalMotor, deps: DepsMotor) {
  const ad = adaptador(canal);
  if (!ad.devolucoes) return 0;
  const agora = deps.agora ?? new Date();
  const lista = await ad.devolucoes(await conexao(canal, deps), new Date(agora.getTime() - 60 * 86400_000), agora);
  for (const c of lista) await gravarDevolucao(canal, c);
  return lista.length;
}

export const valorDevolucao = (dados: unknown) => Number((dados as { valor?: number } | null)?.valor ?? 0);
export const reembolso = (c: { beneficiado: string | null }) => !!c.beneficiado?.includes("complainant");

export type PreviaDevolucao = {
  pode: boolean; motivo?: string; modo?: "CANCELAR" | "DEVOLVER"; vendaId?: string; vendaNumero?: number; pedido?: string;
  itens: { nome: string; quantidade: number }[]; total: number; liquido: number; tarifa: number; passos: string[];
};

/** O que a confirmação vai fazer, em palavras: nada é lançado aqui. */
export async function previaDevolucao(reclamacaoId: string): Promise<PreviaDevolucao> {
  const c = await prisma.reclamacaoMarketplace.findUniqueOrThrow({ where: { id: reclamacaoId } });
  const canal = c.canal as CanalMotor;
  const nome = info(canal).nome;
  const vazio = { itens: [], total: 0, liquido: 0, tarifa: 0, passos: [] };
  if (c.acao !== "PENDENTE") return { pode: false, motivo: "Esta devolução já foi tratada", ...vazio };
  const p = c.pedidoExterno ? await prisma.pedidoMarketplace.findUnique({ where: { canal_externoId: { canal, externoId: c.pedidoExterno } } }) : null;
  if (!p?.vendaId) return { pode: false, motivo: "O pedido desta devolução não virou venda no MXERP: não há o que devolver", ...vazio };
  const v = await prisma.venda.findUniqueOrThrow({ where: { id: p.vendaId }, include: { itens: { include: { produto: { select: { nome: true } } } }, devolucoes: { select: { id: true } } } });
  const itens = v.itens.map((i) => ({ nome: i.produto?.nome ?? i.descricao ?? "Produto", quantidade: Number(i.quantidade) }));
  const base = { vendaId: v.id, vendaNumero: v.numero, pedido: p.externoId, itens, total: Number(v.total), liquido: Number(p.liquido ?? 0), tarifa: Number(p.tarifa ?? 0) };
  if (v.situacao === "CANCELADA") return { pode: false, motivo: `A venda nº ${v.numero} já está cancelada`, ...base, passos: [] };
  if (v.devolucoes.length) return { pode: false, motivo: `A venda nº ${v.numero} já tem devolução lançada`, ...base, passos: [] };
  if (p.etapa !== "LIBERADO") {
    return { pode: true, modo: "CANCELAR", ...base, passos: [`Cancelar a venda nº ${v.numero} (${nome} ainda não tinha repassado o dinheiro)`, "Devolver os produtos ao estoque", "Apagar a conta a receber em aberto"] };
  }
  return {
    pode: true, modo: "DEVOLVER", ...base,
    passos: [
      `Lançar a devolução da venda nº ${v.numero}: os produtos voltam ao estoque`,
      `Lançar o estorno de ${reais(base.total - Math.min(base.tarifa, base.total))} como pago na conta ${doCanal(info(canal))}, hoje (${reais(base.total)} devolvidos ao comprador${base.tarifa ? ` menos ${reais(base.tarifa)} de tarifas que voltam para você` : ""})`,
      "Confira depois o valor no extrato do marketplace",
    ],
  };
}

/** Confirmação da tela: cancela a venda (sem repasse) ou lança a devolução com o estorno pago na conta do marketplace. */
export async function devolver(reclamacaoId: string, usuario: { id: string; nome: string }) {
  const c = await prisma.reclamacaoMarketplace.findUniqueOrThrow({ where: { id: reclamacaoId } });
  const canal = c.canal as CanalMotor;
  const nome = info(canal).nome;
  const pr = await previaDevolucao(reclamacaoId);
  if (!pr.pode || !pr.vendaId) throw new MarketplaceError(pr.motivo ?? "Não é possível devolver esta venda");
  const r = (await integracao(canal))!;
  const marcar = (acao: string, obs: string) => prisma.reclamacaoMarketplace.update({ where: { id: c.id }, data: { acao, acaoEm: new Date(), acaoPor: usuario.nome, acaoObs: obs } });
  return naLoja(r.empresaId, async () => {
    if (pr.modo === "CANCELAR") {
      const cancel = await prisma.situacaoVendaConfig.findFirst({ where: { estoque: "NAO", financeiro: false }, orderBy: { ordem: "asc" } });
      if (!cancel) throw new MarketplaceError("Cadastre uma situação de venda de cancelamento (não lança estoque nem financeiro)");
      await alterarSituacaoPedido(pr.vendaId!, cancel.id, usuario, { observacao: `Devolução ${c.externoId} ${doCanal(info(canal))}: reembolso ao comprador, venda cancelada` });
      await prisma.pedidoMarketplace.updateMany({ where: { vendaId: pr.vendaId! }, data: { etapa: "CANCELADO", erro: null } });
      await marcar("CANCELADA", `Venda nº ${pr.vendaNumero} cancelada`);
      return { modo: "CANCELAR" as const, vendaNumero: pr.vendaNumero! };
    }
    const v = await prisma.venda.findUniqueOrThrow({ where: { id: pr.vendaId! }, include: { itens: true } });
    const dev = await registrarDevolucao({
      vendaId: v.id, tipo: "DEVOLUCAO", itens: v.itens.map((i) => ({ vendaItemId: i.id, quantidade: Number(i.quantidade) })),
      observacao: `Devolução ${c.externoId} ${doCanal(info(canal))} (pedido ${pr.pedido})`,
    }, usuario as Parameters<typeof registrarDevolucao>[1]);
    const conta = r.contaBancariaId ?? (await prisma.lancamento.findFirst({ where: { origemTipo: "VENDA", origemId: v.id, tipo: "RECEBER", contaBancariaId: { not: null } }, select: { contaBancariaId: true } }))?.contaBancariaId ?? null;
    const l = await prisma.lancamento.findFirst({ where: { origemTipo: "DEVOLUCAO", origemId: dev.id, tipo: "PAGAR", pagoEm: null } });
    if (l) {
      const tarifa = Math.min(pr.tarifa, Number(l.valor));
      await prisma.lancamento.update({
        where: { id: l.id },
        data: { pagoEm: diaSP(new Date()), contaBancariaId: conta, desconto: new Prisma.Decimal(tarifa.toFixed(2)), valorPago: new Prisma.Decimal((Number(l.valor) - tarifa).toFixed(2)), observacao: `Estorno do pedido ${pr.pedido} ${noCanal(info(canal))}${tarifa ? "; desconto = tarifas devolvidas pelo marketplace" : ""}` },
      });
    }
    await historico(canal, v.id, `Devolução ${c.externoId} ${doCanal(info(canal))}: devolução nº ${dev.numero} lançada e estorno de ${reais(pr.total - Math.min(pr.tarifa, pr.total))} na conta ${nome} (confirmado por ${usuario.nome})`);
    await prisma.pedidoMarketplace.updateMany({ where: { vendaId: v.id }, data: { erro: null } });
    await marcar("DEVOLVIDA", `Devolução nº ${dev.numero} da venda nº ${pr.vendaNumero}`);
    return { modo: "DEVOLVER" as const, vendaNumero: pr.vendaNumero!, devolucao: dev.numero };
  });
}

/** Aceita o pedido de devolução/reembolso no marketplace (só depois da confirmação na tela). */
export async function aceitarDevolucao(reclamacaoId: string, usuarioNome: string, deps: DepsMotor = {}) {
  const c = await prisma.reclamacaoMarketplace.findUniqueOrThrow({ where: { id: reclamacaoId } });
  const canal = c.canal as CanalMotor;
  const ad = adaptador(canal);
  if (!ad?.aceitarDevolucao) throw new MarketplaceError("Este marketplace não deixa aceitar devolução pela API");
  if (c.status !== "opened") throw new MarketplaceError(`A devolução já está "${statusDevolucao(c.etapa)}" ${noCanal(info(canal))}`);
  await ad.aceitarDevolucao(await conexao(canal, deps), { externoId: c.externoId, tipo: c.tipo, dados: (c.dados as { original?: unknown }).original });
  await prisma.reclamacaoMarketplace.update({ where: { id: c.id }, data: { status: "closed", beneficiado: "complainant", acaoObs: `Aceita ${noCanal(info(canal))} por ${usuarioNome}` } });
}

export async function dispensarDevolucao(reclamacaoId: string, usuarioNome: string, obs: string) {
  await prisma.reclamacaoMarketplace.update({ where: { id: reclamacaoId }, data: { acao: "DISPENSADA", acaoEm: new Date(), acaoPor: usuarioNome, acaoObs: obs.trim() || "Sem devolução no MXERP" } });
}

// ---------- tudo junto + avisos

export type ResumoAtendimento = { avaliacoes: number; mensagens: number; devolucoes: number; avisos: number; chat: string | null; erros: string[] };

export async function sincronizarAtendimento(canal: CanalMotor, deps: DepsAtendimento = {}): Promise<ResumoAtendimento | { ignorado: string }> {
  const r = await integracao(canal);
  if (!r?.refreshTokenCifrado || !r.ativo) return { ignorado: `${info(canal).nome} não conectado` };
  return naLoja(r.empresaId, async () => {
    const res: ResumoAtendimento = { avaliacoes: 0, mensagens: 0, devolucoes: 0, avisos: 0, chat: null, erros: [] };
    const tentar = async (nome: string, fn: () => Promise<number>) => { try { return await fn(); } catch (e) { res.erros.push(`${nome}: ${e instanceof Error ? e.message : String(e)}`); return 0; } };
    res.avaliacoes = await tentar("avaliações", () => sincronizarAvaliacoes(canal, deps));
    res.mensagens = await tentar("chat", async () => {
      const x = await sincronizarChat(canal, deps);
      if (typeof x === "number") return x;
      res.chat = x.semPermissao;
      return 0;
    });
    res.devolucoes = await tentar("devoluções", () => sincronizarDevolucoes(canal, deps));
    await prisma.integracaoMarketplace.update({ where: { id: canal }, data: { ultimoAtendimentoEm: new Date() } });
    if (r.avisoAtendimento && r.avisoNumeros.length) res.avisos = await avisarNovidades(canal, deps);
    return res;
  });
}

/** Um aviso só com o que ainda não foi avisado: avaliações sem resposta, chat e devoluções. */
async function avisarNovidades(canal: CanalMotor, deps: DepsAtendimento) {
  const c = info(canal);
  const desde = new Date(Date.now() - 7 * 86400_000);
  const [avaliacoes, pedidos, devolucoes] = await Promise.all([
    prisma.perguntaMarketplace.findMany({ where: { canal, status: "UNANSWERED", avisadoEm: null, dataPergunta: { gte: desde } }, orderBy: { dataPergunta: "asc" }, take: 10 }),
    prisma.pedidoMarketplace.findMany({ where: { canal, mensagensNaoLidas: { gt: 0 }, mensagemAvisadaEm: null }, take: 10 }),
    prisma.reclamacaoMarketplace.findMany({ where: { canal, avisadoEm: null, acao: "PENDENTE", OR: [{ status: "opened" }, { beneficiado: { contains: "complainant" } }] }, take: 10 }),
  ]);
  if (!avaliacoes.length && !pedidos.length && !devolucoes.length) return 0;
  const linhas = [`*${c.nome}*`];
  if (avaliacoes.length) linhas.push("", `*${avaliacoes.length} ${c.recursos.perguntas ? "pergunta(s)" : "avaliação(ões)"} nova(s):*`, ...avaliacoes.map((p) => `• ${p.nota ? `${"★".repeat(p.nota)}${"☆".repeat(5 - p.nota)} ` : ""}${p.texto ? `"${curto(p.texto, 120)}"` : ""}`));
  if (pedidos.length) linhas.push("", `*Mensagem de comprador em ${pedidos.length} pedido(s):*`, ...pedidos.map((p) => `• pedido ${p.externoId}${p.compradorNome ? ` (${p.compradorNome})` : ""}: ${p.mensagensNaoLidas} não lida(s)`));
  if (devolucoes.length) linhas.push("", `*${devolucoes.length} devolução(ões) ou cancelamento(s):*`, ...devolucoes.map((d) => `• pedido ${d.pedidoExterno ?? "?"}: ${d.motivo ?? "sem motivo"} · ${statusDevolucao(d.etapa)}${reembolso(d) ? ": confirme a devolução no MXERP" : ""}`));
  linhas.push("", `Veja em Vendas › Marketplaces › ${c.nome} › Atendimento.`);
  const n = await avisar(canal, linhas.join("\n"), deps);
  if (!n) return 0;
  const agora = new Date();
  await prisma.perguntaMarketplace.updateMany({ where: { id: { in: avaliacoes.map((p) => p.id) } }, data: { avisadoEm: agora } });
  await prisma.pedidoMarketplace.updateMany({ where: { id: { in: pedidos.map((p) => p.id) } }, data: { mensagemAvisadaEm: agora } });
  await prisma.reclamacaoMarketplace.updateMany({ where: { id: { in: devolucoes.map((d) => d.id) } }, data: { avisadoEm: agora } });
  return n;
}

