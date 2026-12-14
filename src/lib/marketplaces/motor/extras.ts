import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { naLoja } from "@/lib/empresa/loja";
import type { TransporteWhatsapp } from "@/lib/whatsapp/mxchat";
import { custoDoProduto } from "../custosML";
import type { Mudanca } from "../extrasML";
import { NAO_ENCERRADO } from "../tipos";
import { MarketplaceError, type DepsMotor } from "./adaptador";
import { custosCanal, noCanal, oCanal, type CanalMotor } from "./canais";
import { avisar } from "./atendimento";
import { conexao, fixosDoCanal, info, integracao } from "./motor";
import { adaptador } from "./registro";

/**
 * Extras dos canais do motor:
 *  - promoções da loja: as que estão no ar ou agendadas, com a margem no preço promocional; criar e tirar produto
 *    de promoção só pela tela, com a simulação da margem e a confirmação;
 *  - alerta diário no WhatsApp e a rotina de uma vez por dia (anúncios, análise, promoções, alerta).
 */

const D = (v: number) => new Prisma.Decimal(v.toFixed(2));
const diaIso = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Margem e lucro de um anúncio num preço (custo do produto ligado). */
export async function margemNoPreco(anuncioRefId: string, preco: number) {
  const a = await prisma.anuncioMarketplace.findUniqueOrThrow({ where: { id: anuncioRefId } });
  if (!a.produtoId) throw new MarketplaceError("Ligue o anúncio a um produto para calcular a margem");
  const canal = a.canal as CanalMotor;
  const r = await integracao(canal);
  const fixos = await fixosDoCanal(canal, r);
  const c = custosCanal(preco, { ...fixos, custo: await custoDoProduto(a.produtoId) });
  return { margemPct: c.margemPct, lucro: c.lucro, margemMinima: Number(r?.margemMinimaPct ?? 10) };
}

/** Promoções no ar e agendadas, um registro por anúncio, com a margem no preço promocional. */
export async function sincronizarPromocoes(canal: CanalMotor, deps: DepsMotor = {}) {
  const ad = adaptador(canal);
  if (!ad.promocoes) return 0;
  const lista = await ad.promocoes(await conexao(canal, deps));
  const fixos = await fixosDoCanal(canal);
  await prisma.promocaoMarketplace.updateMany({ where: { canal }, data: { visto: false } });
  for (const x of lista) {
    const a = await prisma.anuncioMarketplace.findFirst({ where: { canal, anuncioId: x.anuncioId, ...NAO_ENCERRADO }, orderBy: { variacaoId: "asc" } });
    const promo = x.precoPromo ?? 0;
    const c = a?.produtoId && promo > 0 ? custosCanal(promo, { ...fixos, custo: await custoDoProduto(a.produtoId) }) : null;
    const original = x.precoOriginal ?? (a?.preco != null ? Number(a.preco) : null);
    const dados = {
      tipo: x.tipo, nome: x.nome, inicio: x.inicio, fim: x.fim, status: x.noAr ? "started" : "pending",
      precoOriginal: original && original > 0 ? D(original) : null, precoPromo: promo > 0 ? D(promo) : null,
      margemPct: c ? D(c.margemPct) : null, lucro: c ? D(c.lucro) : null, visto: true, erro: null,
    };
    await prisma.promocaoMarketplace.upsert({
      where: { canal_promocaoId_anuncioId: { canal, promocaoId: x.promocaoId, anuncioId: x.anuncioId } },
      create: { canal, promocaoId: x.promocaoId, anuncioId: x.anuncioId, ...dados }, update: dados,
    });
  }
  await prisma.promocaoMarketplace.deleteMany({ where: { canal, visto: false } });
  return lista.length;
}

/**
 * Cria uma promoção para um anúncio (todas as variações com o mesmo preço). Só é chamada depois da confirmação na
 * tela, que mostra a margem no preço promocional.
 */
export async function criarPromocao(d: { anuncioRefId: string; preco: number; inicio: Date; fim: Date; nome?: string; limite?: number }, deps: DepsMotor = {}) {
  const a = await prisma.anuncioMarketplace.findUniqueOrThrow({ where: { id: d.anuncioRefId } });
  const canal = a.canal as CanalMotor;
  const ad = adaptador(canal);
  if (!ad?.criarPromocao) throw new MarketplaceError("Este marketplace não deixa criar promoção pela API");
  if (!(d.preco > 0)) throw new MarketplaceError("Informe o preço promocional");
  if (a.preco != null && d.preco >= Number(a.preco)) throw new MarketplaceError(`O preço promocional tem que ser menor que o preço atual (${reais(Number(a.preco))})`);
  const agora = deps.agora ?? new Date();
  const inicio = d.inicio.getTime() < agora.getTime() + 10 * 60_000 ? new Date(agora.getTime() + 15 * 60_000) : d.inicio;
  if (d.fim.getTime() <= inicio.getTime() + 60 * 60_000) throw new MarketplaceError("O fim da promoção tem que ser pelo menos 1 hora depois do início");
  const variacoes = (await prisma.anuncioMarketplace.findMany({ where: { canal, anuncioId: a.anuncioId, ...NAO_ENCERRADO }, select: { variacaoId: true } })).map((v) => v.variacaoId).filter(Boolean);
  const cx = await conexao(canal, deps);
  const r = await ad.criarPromocao(cx, {
    anuncioId: a.anuncioId, variacoes, preco: Math.round(d.preco * 100) / 100, inicio, fim: d.fim, nome: (d.nome?.trim() || `MXERP ${a.titulo}`).slice(0, 50), limite: Math.max(0, Math.floor(d.limite ?? 0)),
  });
  await sincronizarPromocoes(canal, deps).catch(() => 0);
  return { promocaoId: r.promocaoId, inicio };
}

/** Tira o anúncio de uma promoção (com confirmação na tela). */
export async function sairPromocao(promocaoRefId: string, deps: DepsMotor = {}) {
  const p = await prisma.promocaoMarketplace.findUniqueOrThrow({ where: { id: promocaoRefId } });
  const canal = p.canal as CanalMotor;
  const ad = adaptador(canal);
  if (!ad?.sairPromocao) throw new MarketplaceError("Este marketplace não deixa mexer na promoção pela API");
  try {
    await ad.sairPromocao(await conexao(canal, deps), p.promocaoId, p.anuncioId);
    await prisma.promocaoMarketplace.delete({ where: { id: p.id } });
  } catch (e) {
    await prisma.promocaoMarketplace.update({ where: { id: p.id }, data: { erro: e instanceof Error ? e.message : String(e) } });
    throw e;
  }
}

// ---------- alerta diário e rotina

/** Resumo do dia no WhatsApp: anúncios que viraram prejuízo ou zeraram o estoque, e o que está esperando alguém. */
export async function alertaDiario(canal: CanalMotor, mudancas: Mudanca[], deps: { whatsapp?: TransporteWhatsapp; agora?: Date; forcar?: boolean } = {}) {
  const c = info(canal);
  const r = await integracao(canal);
  if (!r?.avisoDiario || !r.avisoNumeros.length) return { enviado: 0, motivo: "aviso diário desligado ou sem número" };
  const hoje = diaIso(deps.agora ?? new Date());
  if (r.ultimoAlertaDia === hoje && !deps.forcar) return { enviado: 0, motivo: "já enviado hoje" };
  const [devolucoes, sugestoes, semVinculo, mensagens] = await Promise.all([
    prisma.reclamacaoMarketplace.count({ where: { canal, acao: "PENDENTE", OR: [{ status: "opened" }, { beneficiado: { contains: "complainant" } }] } }),
    prisma.anuncioMarketplace.count({ where: { canal, precoSugerido: { not: null }, status: "active" } }),
    naLoja(r.empresaId, () => prisma.pedidoMarketplace.count({ where: { canal, etapa: "SEM_VINCULO" } })),
    naLoja(r.empresaId, () => prisma.pedidoMarketplace.count({ where: { canal, mensagensNaoLidas: { gt: 0 } } })),
  ]);
  const grupo = (tipo: Mudanca["tipo"], titulo: string) => {
    const l = mudancas.filter((m) => m.tipo === tipo);
    return l.length ? ["", `*${titulo} (${l.length}):*`, ...l.slice(0, 8).map((m) => `• ${m.titulo.slice(0, 45)}: ${m.detalhe}`), ...(l.length > 8 ? [`… e mais ${l.length - 8}`] : [])] : [];
  };
  const pend = [
    devolucoes && `${devolucoes} devolução(ões) para ver`, mensagens && `${mensagens} pedido(s) com mensagem do comprador`,
    sugestoes && `${sugestoes} sugestão(ões) de preço para confirmar`, semVinculo && `${semVinculo} pedido(s) esperando ligar o produto`,
  ].filter(Boolean);
  if (!mudancas.length && !pend.length) {
    await prisma.integracaoMarketplace.update({ where: { id: canal }, data: { ultimoAlertaDia: hoje } });
    return { enviado: 0, motivo: "nada a avisar" };
  }
  const texto = [
    `*${c.nome}: resumo do dia*`, ...grupo("PREJUIZO", "Viraram prejuízo"), ...grupo("ESTOQUE", "Estoque zerado"),
    ...(pend.length ? ["", `Esperando você: ${pend.join(", ")}.`] : []), "", `Veja em Vendas › Marketplaces › ${c.nome}.`,
  ].join("\n");
  const n = await avisar(canal, texto, deps);
  if (n) await prisma.integracaoMarketplace.update({ where: { id: canal }, data: { ultimoAlertaDia: hoje } });
  return { enviado: n };
}

/** Uma vez por dia (agendador): analisa os anúncios (trazendo da API), atualiza promoções e manda o alerta do dia. */
export async function rotinaDiaria(canal: CanalMotor, deps: DepsMotor & { whatsapp?: TransporteWhatsapp } = {}) {
  const r = await integracao(canal);
  if (!r?.refreshTokenCifrado || !r.ativo) return { ignorado: `${info(canal).nome} não conectado` };
  const { analisarAnuncios } = await import("./anuncios");
  return naLoja(r.empresaId, async () => {
    const erros: string[] = [];
    const tentar = async <T>(nome: string, fn: () => Promise<T>) => { try { return await fn(); } catch (e) { erros.push(`${nome}: ${e instanceof Error ? e.message : String(e)}`); return null; } };
    const analise = await tentar("análise", () => analisarAnuncios(canal, deps));
    await tentar("promoções", () => sincronizarPromocoes(canal, deps));
    const alerta = await tentar("alerta", () => alertaDiario(canal, analise?.mudancas ?? [], deps));
    return { analise: analise ? { anuncios: analise.anuncios, ganhando: analise.ganhando, perdendo: analise.perdendo, sugestoes: analise.sugestoes } : null, alerta, erros };
  });
}

export const textoSemPromocao = (canal: CanalMotor) => `${oCanal(info(canal))} não deixa criar promoção pela API: crie ${noCanal(info(canal))}`;
