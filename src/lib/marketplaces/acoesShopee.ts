"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { exigirUsuario } from "@/lib/auth/atual";
import { prisma } from "@/lib/db";
import type { Resultado } from "./acoes";
import { CANAL_SHOPEE } from "./tiposShopee";

const erro = (e: unknown) => ({ ok: false, mensagem: e instanceof Error ? e.message : String(e) });
const str = (x: FormDataEntryValue | null) => String(x ?? "").trim();
const numero = (x: FormDataEntryValue | null) => { const t = str(x); return Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t); };
const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const BASE = "/marketplaces/shopee";
const atualizar = () => { for (const p of ["/marketplaces", BASE, `${BASE}/anuncios`, `${BASE}/publicar`, `${BASE}/atendimento`, `${BASE}/promocoes`]) revalidatePath(p); };

// ---------- configuração e conexão (só o administrador)

export async function salvarConfigShopeeAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN"]);
  try {
    const { salvarConfigShopee } = await import("./shopee");
    await salvarConfigShopee({
      ativo: form.get("ativo") === "on", partnerId: str(form.get("partnerId")), partnerKey: str(form.get("partnerKey")), redirectUri: str(form.get("redirectUri")), apiHost: str(form.get("apiHost")),
      empresaId: str(form.get("empresaId")), contaBancariaId: str(form.get("contaBancariaId")), situacaoVendaId: str(form.get("situacaoVendaId")),
      formaPagamentoId: str(form.get("formaPagamentoId")), canalVenda: str(form.get("canalVenda")), importarDesde: str(form.get("importarDesde")),
      cancelarAuto: form.get("cancelarAuto") === "on", sincronizarAuto: form.get("sincronizarAuto") === "on",
      impostoPct: str(form.get("impostoPct")), embalagemCusto: str(form.get("embalagemCusto")), outrosCustosPct: str(form.get("outrosCustosPct")),
      margemMinimaPct: str(form.get("margemMinimaPct")), sincronizarEstoque: form.get("sincronizarEstoque") === "on",
      diasLiberacao: str(form.get("diasLiberacao")), faixas: String(form.get("faixas") ?? ""), tarifaExtraItem: str(form.get("tarifaExtraItem")),
      avisoNumeros: str(form.get("avisoNumeros")), avisoAtendimento: form.get("avisoAtendimento") === "on", avisoDiario: form.get("avisoDiario") === "on",
    });
    atualizar();
    return { ok: true, mensagem: "Configuração da Shopee salva" };
  } catch (e) { return erro(e); }
}

export async function irParaAutorizacaoShopeeAcao() {
  await exigirUsuario(["ADMIN"]);
  const { linkAutorizacaoShopee } = await import("./shopee");
  let url: string;
  try { url = await linkAutorizacaoShopee(); } catch (e) { redirect(`${BASE}?erro=${encodeURIComponent(e instanceof Error ? e.message : String(e))}`); }
  redirect(url);
}

export async function conectarShopeeAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN"]);
  try {
    const { conectarShopee } = await import("./shopee");
    const c = await conectarShopee(str(form.get("codigo")));
    atualizar();
    return { ok: true, mensagem: `Loja ${c.shopNome} conectada. Clique em "Sincronizar agora" para trazer os pedidos.` };
  } catch (e) { return erro(e); }
}

export async function desconectarShopeeAcao(): Promise<Resultado> {
  await exigirUsuario(["ADMIN"]);
  try { const { desconectarShopee } = await import("./shopee"); await desconectarShopee(); atualizar(); return { ok: true, mensagem: "Loja desconectada" }; } catch (e) { return erro(e); }
}

// ---------- pedidos

export async function sincronizarShopeeAcao(_: Resultado, _form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { sincronizarShopee } = await import("./shopee");
    const r = await sincronizarShopee();
    atualizar();
    if ("ignorado" in r) return { ok: false, mensagem: `Nada feito: ${r.ignorado}` };
    return {
      ok: !r.erros.length,
      mensagem: `${r.pedidos} pedido(s) conferido(s): ${r.vendas} venda(s) nova(s), ${r.baixas} repasse(s) baixado(s), ${r.cancelados} cancelado(s)${r.semVinculo ? `, ${r.semVinculo} esperando ligar o produto` : ""}${r.erros.length ? `. Erros: ${r.erros.slice(0, 3).join(" · ")}` : ""}`,
    };
  } catch (e) { atualizar(); return erro(e); }
}

export async function reprocessarPedidoShopeeAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { reprocessarPedidoShopee } = await import("./shopee");
    const id = str(form.get("id"));
    const r = await reprocessarPedidoShopee(id);
    atualizar();
    const depois = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { id } });
    return { ok: r.etapa !== "ERRO", mensagem: depois.erro ?? "Pedido atualizado" };
  } catch (e) { atualizar(); return erro(e); }
}

// ---------- anúncios

export async function vincularAnuncioShopeeAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { vincularAnuncioShopee } = await import("./shopee");
    const r = await vincularAnuncioShopee(str(form.get("id")), str(form.get("codigo")));
    atualizar();
    return { ok: true, mensagem: str(form.get("codigo")) ? `Anúncio ligado${r.reprocessados ? `; ${r.reprocessados} pedido(s) viraram venda` : ""}` : "Vínculo removido" };
  } catch (e) { return erro(e); }
}

export async function importarAnunciosShopeeAcao(_: Resultado, _form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { importarAnunciosShopee } = await import("./anunciosShopee");
    const r = await importarAnunciosShopee();
    atualizar();
    return { ok: true, mensagem: `${r.anuncios} anúncio(s) trazido(s) da Shopee, ${r.ligados} ligado(s) a produto` };
  } catch (e) { return erro(e); }
}

/** Lista para a análise feita um a um na tela (com a barra "12 de 80 anúncios"). */
export async function anunciosShopeeParaAnalisarAcao(): Promise<string[]> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  const { importarAnunciosShopee } = await import("./anunciosShopee");
  await importarAnunciosShopee();
  const lista = await prisma.anuncioMarketplace.findMany({ where: { canal: CANAL_SHOPEE, status: { in: ["active", "paused"] } }, select: { id: true }, orderBy: { anuncioId: "asc" } });
  return lista.map((a) => a.id);
}

export async function analisarUmAnuncioShopeeAcao(id: string): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { analisarAnunciosShopee } = await import("./anunciosShopee");
    const r = await analisarAnunciosShopee({ ids: [id] });
    if (r.erros.length) return { ok: false, mensagem: r.erros[0] };
    await prisma.integracaoMarketplace.update({ where: { id: CANAL_SHOPEE }, data: { ultimaAnaliseEm: new Date(), ultimaAnaliseMsg: "Análise feita pela tela" } });
    return { ok: true, mensagem: "Analisado" };
  } catch (e) { return erro(e); }
}

export async function enviarEstoqueShopeeAcao(_: Resultado, _form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { sincronizarEstoqueShopee } = await import("./anunciosShopee");
    const r = await sincronizarEstoqueShopee({ forcar: true });
    atualizar();
    if ("ignorado" in r) return { ok: false, mensagem: r.ignorado };
    return { ok: !r.erros.length, mensagem: `${r.enviados} de ${r.conferidos} anúncio(s) com estoque enviado${r.erros.length ? `. Erros: ${r.erros.slice(0, 2).join(" · ")}` : ""}` };
  } catch (e) { return erro(e); }
}

export async function alterarPrecoShopeeAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { alterarAnuncioShopee } = await import("./anunciosShopee");
    const preco = numero(form.get("preco"));
    await alterarAnuncioShopee(str(form.get("id")), { preco });
    atualizar();
    return { ok: true, mensagem: `Preço alterado para ${reais(preco)} na Shopee` };
  } catch (e) { atualizar(); return erro(e); }
}

export async function pausarAnuncioShopeeAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { alterarAnuncioShopee } = await import("./anunciosShopee");
    const status = str(form.get("status")) === "active" ? "active" : "paused";
    await alterarAnuncioShopee(str(form.get("id")), { status });
    atualizar();
    return { ok: true, mensagem: status === "active" ? "Anúncio reativado" : "Anúncio pausado" };
  } catch (e) { atualizar(); return erro(e); }
}

export async function aplicarSugestaoShopeeAcao(id: string): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { aplicarSugestaoShopee } = await import("./anunciosShopee");
    const preco = await aplicarSugestaoShopee(id);
    return { ok: true, mensagem: `Preço alterado para ${reais(preco)}` };
  } catch (e) { return erro(e); }
}

// ---------- publicação

export async function categoriasShopeeAcao(titulo: string) {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { ClienteShopee } = await import("./shopee");
    const { sugerirCategoriasShopee } = await import("./anunciosShopee");
    return { ok: true as const, lista: await sugerirCategoriasShopee(await ClienteShopee.criar(), titulo) };
  } catch (e) { return { ok: false as const, mensagem: e instanceof Error ? e.message : String(e) }; }
}

export async function atributosShopeeAcao(categoriaId: number) {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { ClienteShopee } = await import("./shopee");
    const { atributosShopee } = await import("./anunciosShopee");
    return { ok: true as const, lista: await atributosShopee(await ClienteShopee.criar(), categoriaId) };
  } catch (e) { return { ok: false as const, mensagem: e instanceof Error ? e.message : String(e) }; }
}

export async function publicarShopeeAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { publicarProdutoShopee } = await import("./anunciosShopee");
    const atributos: Record<string, string> = {};
    for (const [k, v] of form.entries()) if (k.startsWith("attr_")) atributos[k.slice(5)] = String(v);
    const a = await publicarProdutoShopee({
      produtoId: str(form.get("produtoId")), titulo: str(form.get("titulo")), categoriaId: Number(str(form.get("categoriaId"))),
      preco: numero(form.get("preco")), quantidade: numero(form.get("quantidade")), descricao: String(form.get("descricao") ?? ""), atributos,
    });
    atualizar();
    return { ok: true, mensagem: `Publicado: ${a.anuncioId}${a.permalink ? ` (${a.permalink})` : ""}` };
  } catch (e) { return erro(e); }
}

export async function publicarLoteShopeeAcao(produtoId: string): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  const { publicarAutomaticoShopee } = await import("./anunciosShopee");
  const r = await publicarAutomaticoShopee(produtoId);
  if (r.ok) atualizar();
  return r;
}

// ---------- atendimento

export async function atualizarAtendimentoShopeeAcao(_: Resultado, _form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { sincronizarAtendimentoShopee } = await import("./atendimentoShopee");
    const r = await sincronizarAtendimentoShopee();
    atualizar();
    if ("ignorado" in r) return { ok: false, mensagem: r.ignorado };
    return { ok: !r.erros.length, mensagem: r.erros.length ? r.erros.join(" · ") : `Atualizado: ${r.avaliacoes} avaliação(ões), ${r.devolucoes} devolução(ões)${r.chat ? ". Chat indisponível para o app" : `, ${r.mensagens} conversa(s) não lida(s)`}` };
  } catch (e) { return erro(e); }
}

export async function responderAvaliacaoShopeeAcao(_: Resultado, form: FormData): Promise<Resultado> {
  const u = await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { responderAvaliacaoShopee } = await import("./atendimentoShopee");
    await responderAvaliacaoShopee(str(form.get("id")), str(form.get("texto")), u.nome);
    atualizar();
    return { ok: true, mensagem: "Resposta publicada na Shopee" };
  } catch (e) { return erro(e); }
}

export async function enviarMensagemShopeeAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { enviarMensagemShopee } = await import("./atendimentoShopee");
    await enviarMensagemShopee(str(form.get("pedidoId")), str(form.get("texto")));
    atualizar();
    return { ok: true, mensagem: "Mensagem enviada ao comprador" };
  } catch (e) { return erro(e); }
}

export async function devolverShopeeAcao(_: Resultado, form: FormData): Promise<Resultado> {
  const u = await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { devolverShopee } = await import("./atendimentoShopee");
    const r = await devolverShopee(str(form.get("id")), { id: u.id, nome: u.nome });
    atualizar(); revalidatePath("/vendas");
    return { ok: true, mensagem: r.modo === "CANCELAR" ? `Venda nº ${r.vendaNumero} cancelada: estoque devolvido e conta a receber apagada` : `Devolução nº ${r.devolucao} lançada na venda nº ${r.vendaNumero}, com o estorno na conta da Shopee` };
  } catch (e) { return erro(e); }
}

export async function aceitarDevolucaoShopeeAcao(_: Resultado, form: FormData): Promise<Resultado> {
  const u = await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { aceitarDevolucaoShopee } = await import("./atendimentoShopee");
    await aceitarDevolucaoShopee(str(form.get("id")), u.nome);
    atualizar();
    return { ok: true, mensagem: "Devolução aceita na Shopee. Agora confirme a devolução da venda no MXERP" };
  } catch (e) { return erro(e); }
}

export async function dispensarDevolucaoShopeeAcao(_: Resultado, form: FormData): Promise<Resultado> {
  const u = await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { dispensarDevolucaoShopee } = await import("./atendimentoShopee");
    await dispensarDevolucaoShopee(str(form.get("id")), u.nome, str(form.get("obs")));
    atualizar();
    return { ok: true, mensagem: "Marcada como resolvida sem devolução no MXERP" };
  } catch (e) { return erro(e); }
}

// ---------- promoções e saúde da loja

export async function atualizarExtrasShopeeAcao(_: Resultado, _form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { sincronizarExtrasShopee } = await import("./extrasShopee");
    const r = await sincronizarExtrasShopee();
    atualizar();
    return { ok: !r.erros.length, mensagem: r.erros.length ? r.erros.join(" · ") : `Atualizado: ${r.promocoes ?? 0} produto(s) em promoção` };
  } catch (e) { return erro(e); }
}

/** Margem no preço digitado para a promoção (a tela mostra antes de pedir a confirmação). */
export async function simularPromocaoShopeeAcao(anuncioRefId: string, preco: number): Promise<{ ok: boolean; mensagem: string; margemPct?: number; lucro?: number; margemMinima?: number }> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { margemNoPrecoShopee } = await import("./extrasShopee");
    return { ok: true, mensagem: "", ...(await margemNoPrecoShopee(anuncioRefId, preco)) };
  } catch (e) { return erro(e); }
}

export async function criarPromocaoShopeeAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { criarPromocaoShopee } = await import("./extrasShopee");
    const dia = (k: string, fim = false) => { const v = str(form.get(k)); if (!v) throw new Error("Informe o início e o fim da promoção"); return new Date(`${v}T${fim ? "23:59:00" : "00:00:00"}-03:00`); };
    const r = await criarPromocaoShopee({ anuncioRefId: str(form.get("id")), preco: numero(form.get("preco")), inicio: dia("inicio"), fim: dia("fim", true), nome: str(form.get("nome")), limite: numero(form.get("limite")) || 0 });
    atualizar();
    return { ok: true, mensagem: `Promoção criada na Shopee (nº ${r.discountId}), começa em ${r.inicio.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" })}` };
  } catch (e) { return erro(e); }
}

export async function sairPromocaoShopeeAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { sairPromocaoShopee } = await import("./extrasShopee");
    await sairPromocaoShopee(str(form.get("id")));
    atualizar();
    return { ok: true, mensagem: "Produto retirado da promoção" };
  } catch (e) { atualizar(); return erro(e); }
}
