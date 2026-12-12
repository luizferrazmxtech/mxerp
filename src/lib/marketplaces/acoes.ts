"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { exigirUsuario } from "@/lib/auth/atual";
import { prisma } from "@/lib/db";
import {
  ClienteML, conectarML, desconectarML, linkAutorizacaoML, processarPedidoML, salvarConfigML, sincronizarMercadoLivre, vincularAnuncio, type PedidoML,
} from "./mercadolivre";

export type Resultado = { ok: boolean; mensagem: string } | null;
const erro = (e: unknown) => ({ ok: false, mensagem: e instanceof Error ? e.message : String(e) });
const str = (x: FormDataEntryValue | null) => String(x ?? "").trim();
const atualizar = () => { revalidatePath("/marketplaces"); revalidatePath("/marketplaces/mercado-livre"); revalidatePath("/marketplaces/anuncios"); };

/** Vendas › Marketplaces › Mercado Livre: dados do aplicativo e regras das vendas geradas (só o administrador). */
export async function salvarConfigMLAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN"]);
  try {
    await salvarConfigML({
      ativo: form.get("ativo") === "on", clientId: str(form.get("clientId")), clientSecret: str(form.get("clientSecret")), redirectUri: str(form.get("redirectUri")),
      empresaId: str(form.get("empresaId")), contaBancariaId: str(form.get("contaBancariaId")), situacaoVendaId: str(form.get("situacaoVendaId")),
      formaPagamentoId: str(form.get("formaPagamentoId")), canalVenda: str(form.get("canalVenda")), importarDesde: str(form.get("importarDesde")),
      cancelarAuto: form.get("cancelarAuto") === "on", sincronizarAuto: form.get("sincronizarAuto") === "on",
      impostoPct: str(form.get("impostoPct")), embalagemCusto: str(form.get("embalagemCusto")), outrosCustosPct: str(form.get("outrosCustosPct")),
      margemMinimaPct: str(form.get("margemMinimaPct")), tipoAnuncioPadrao: str(form.get("tipoAnuncioPadrao")), sincronizarEstoque: form.get("sincronizarEstoque") === "on",
      avisoNumeros: str(form.get("avisoNumeros")), avisoAtendimento: form.get("avisoAtendimento") === "on", avisoDiario: form.get("avisoDiario") === "on",
    });
    atualizar();
    return { ok: true, mensagem: "Configuração do Mercado Livre salva" };
  } catch (e) { return erro(e); }
}

/** Botão "Conectar com o Mercado Livre": leva para a tela de autorização do Mercado Livre. */
export async function irParaAutorizacaoMLAcao() {
  await exigirUsuario(["ADMIN"]);
  let url: string;
  try { url = await linkAutorizacaoML(); } catch (e) { redirect(`/marketplaces/mercado-livre?erro=${encodeURIComponent(e instanceof Error ? e.message : String(e))}`); }
  redirect(url);
}

/** Código (ou endereço final) colado à mão, quando a URL de redirecionamento não é o próprio ERP. */
export async function conectarMLAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN"]);
  try {
    const c = await conectarML(str(form.get("codigo")));
    atualizar();
    return { ok: true, mensagem: `Conta ${c.contaNome} conectada. Clique em "Sincronizar agora" para trazer os pedidos.` };
  } catch (e) { return erro(e); }
}

export async function desconectarMLAcao(): Promise<Resultado> {
  await exigirUsuario(["ADMIN"]);
  try { await desconectarML(); atualizar(); return { ok: true, mensagem: "Conta desconectada" }; } catch (e) { return erro(e); }
}

export async function sincronizarMLAcao(_: Resultado, _form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const r = await sincronizarMercadoLivre();
    atualizar();
    if ("ignorado" in r) return { ok: false, mensagem: `Nada feito: ${r.ignorado}` };
    return {
      ok: !r.erros.length,
      mensagem: `${r.pedidos} pedido(s) conferido(s): ${r.vendas} venda(s) nova(s), ${r.baixas} baixa(s), ${r.cancelados} cancelado(s)${r.semVinculo ? `, ${r.semVinculo} esperando ligar o produto` : ""}${r.erros.length ? `. Erros: ${r.erros.slice(0, 3).join(" · ")}` : ""}`,
    };
  } catch (e) { atualizar(); return erro(e); }
}

/** Anúncios: liga (ou desliga, com o código em branco) um anúncio a um produto pelo código. */
export async function vincularAnuncioAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const r = await vincularAnuncio(str(form.get("id")), str(form.get("codigo")));
    atualizar();
    return { ok: true, mensagem: str(form.get("codigo")) ? `Anúncio ligado${r.reprocessados ? `; ${r.reprocessados} pedido(s) viraram venda` : ""}` : "Vínculo removido" };
  } catch (e) { return erro(e); }
}

/** Pedido com erro: tenta de novo (consulta o pedido e o pagamento outra vez). */
export async function reprocessarPedidoAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const p = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { id: str(form.get("id")) } });
    if (p.etapa === "GERANDO" && !p.vendaId) await prisma.pedidoMarketplace.update({ where: { id: p.id }, data: { etapa: "ERRO" } });
    const ml = await ClienteML.criar();
    const pedido = await ml.get<PedidoML>(`/orders/${p.externoId}`);
    const r = await processarPedidoML(ml, pedido);
    atualizar();
    const depois = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { id: p.id } });
    return { ok: r.etapa !== "ERRO", mensagem: depois.erro ?? "Pedido atualizado" };
  } catch (e) { atualizar(); return erro(e); }
}

// ---------- anúncios: importar, analisar, estoque, preço

const atualizarAnuncios = () => { revalidatePath("/marketplaces/anuncios"); revalidatePath("/marketplaces/publicar"); };
const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const numero = (x: FormDataEntryValue | null) => { const t = str(x); return Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t); };

export async function importarAnunciosAcao(_: Resultado, _form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { importarAnunciosML } = await import("./anunciosML");
    const r = await importarAnunciosML();
    atualizarAnuncios();
    return { ok: true, mensagem: `${r.anuncios} anúncio(s) trazido(s) do Mercado Livre, ${r.ligados} ligado(s) a produto` };
  } catch (e) { return erro(e); }
}

/** Lista para a análise feita um a um na tela (com a barra "12 de 80 anúncios"). */
export async function anunciosParaAnalisarAcao(): Promise<string[]> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  const { importarAnunciosML } = await import("./anunciosML");
  await importarAnunciosML();
  // o gasto do Mercado Ads entra na margem: traz antes de analisar (conta sem Ads não atrapalha)
  try {
    const { ClienteML } = await import("./mercadolivre");
    const { sincronizarAdsML } = await import("./extrasML");
    await sincronizarAdsML(await ClienteML.criar());
  } catch { /* segue sem Ads */ }
  const lista = await prisma.anuncioMarketplace.findMany({ where: { canal: "MERCADO_LIVRE", status: { in: ["active", "paused"] } }, select: { id: true }, orderBy: { anuncioId: "asc" } });
  return lista.map((a) => a.id);
}

export async function analisarUmAnuncioAcao(id: string): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { analisarAnunciosML } = await import("./anunciosML");
    const r = await analisarAnunciosML({ ids: [id] });
    if (r.erros.length) return { ok: false, mensagem: r.erros[0] };
    await prisma.integracaoMarketplace.update({ where: { id: "MERCADO_LIVRE" }, data: { ultimaAnaliseEm: new Date(), ultimaAnaliseMsg: "Análise feita pela tela" } });
    return { ok: true, mensagem: "Analisado" };
  } catch (e) { return erro(e); }
}

export async function enviarEstoqueAcao(_: Resultado, _form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { sincronizarEstoqueML } = await import("./anunciosML");
    const r = await sincronizarEstoqueML({ forcar: true });
    atualizarAnuncios();
    if ("ignorado" in r) return { ok: false, mensagem: r.ignorado };
    return { ok: !r.erros.length, mensagem: `${r.enviados} de ${r.conferidos} anúncio(s) com estoque enviado${r.erros.length ? `. Erros: ${r.erros.slice(0, 2).join(" · ")}` : ""}` };
  } catch (e) { return erro(e); }
}

export async function alterarPrecoAnuncioAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { alterarAnuncioML } = await import("./anunciosML");
    const preco = numero(form.get("preco"));
    await alterarAnuncioML(str(form.get("id")), { preco });
    atualizarAnuncios();
    return { ok: true, mensagem: `Preço alterado para ${reais(preco)} no Mercado Livre` };
  } catch (e) { atualizarAnuncios(); return erro(e); }
}

export async function pausarAnuncioAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { alterarAnuncioML } = await import("./anunciosML");
    const status = str(form.get("status")) === "active" ? "active" : "paused";
    await alterarAnuncioML(str(form.get("id")), { status });
    atualizarAnuncios();
    return { ok: true, mensagem: status === "active" ? "Anúncio reativado" : "Anúncio pausado" };
  } catch (e) { atualizarAnuncios(); return erro(e); }
}

// ---------- custos

export type RespostaSimulacao = { ok: true; s: import("./custosML").Simulacao; sugerido?: { preco: number; margemPct: number } } | { ok: false; mensagem: string };

/** Calculadora: tarifa e frete do Mercado Livre no preço informado + custo, imposto e embalagem; e o preço para a margem pedida. */
export async function simularAcao(d: { preco: number; custo: number; tipo: string; categoriaId?: string; anuncioId?: string; produtoId?: string; margemPct?: number }): Promise<RespostaSimulacao> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { ClienteML } = await import("./mercadolivre");
    const { simularPreco, precoParaMargem, medidasDoProduto } = await import("./custosML");
    const ml = await ClienteML.criar();
    const p = d.produtoId ? await prisma.produto.findUnique({ where: { id: d.produtoId }, select: { peso: true, pesoBruto: true, altura: true, largura: true, comprimento: true } }) : null;
    const base = { custo: d.custo, tipo: d.tipo, categoriaId: d.categoriaId || null, itemId: d.anuncioId || null, medidas: p ? medidasDoProduto(p) : null };
    const s = await simularPreco(ml, { ...base, preco: d.preco });
    if (d.margemPct == null || !(d.custo > 0)) return { ok: true, s };
    const m = await precoParaMargem(ml, { ...base, margemPct: d.margemPct, precoInicial: d.preco || d.custo * 2 });
    return { ok: true, s, sugerido: { preco: m.preco, margemPct: m.simulacao.margemPct } };
  } catch (e) { return { ok: false, mensagem: e instanceof Error ? e.message : String(e) }; }
}

// ---------- publicação

export async function categoriasAcao(titulo: string) {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { ClienteML } = await import("./mercadolivre");
    const { sugerirCategorias } = await import("./publicarML");
    return { ok: true as const, lista: await sugerirCategorias(await ClienteML.criar(), titulo) };
  } catch (e) { return { ok: false as const, mensagem: e instanceof Error ? e.message : String(e) }; }
}

export async function atributosAcao(categoriaId: string) {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { ClienteML } = await import("./mercadolivre");
    const { atributosObrigatorios } = await import("./publicarML");
    return { ok: true as const, lista: await atributosObrigatorios(await ClienteML.criar(), categoriaId) };
  } catch (e) { return { ok: false as const, mensagem: e instanceof Error ? e.message : String(e) }; }
}

export async function publicarAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { publicarProdutoML } = await import("./publicarML");
    const atributos: Record<string, string> = {};
    for (const [k, v] of form.entries()) if (k.startsWith("attr_")) atributos[k.slice(5)] = String(v);
    const a = await publicarProdutoML({
      produtoId: str(form.get("produtoId")), titulo: str(form.get("titulo")), categoriaId: str(form.get("categoriaId")), tipo: str(form.get("tipo")) || "gold_special",
      preco: numero(form.get("preco")), quantidade: numero(form.get("quantidade")), condicao: str(form.get("condicao")) === "used" ? "used" : "new",
      garantia: str(form.get("garantia")), descricao: str(form.get("descricao")), atributos,
    });
    atualizarAnuncios();
    return { ok: true, mensagem: `Publicado: ${a.anuncioId}${a.permalink ? ` (${a.permalink})` : ""}` };
  } catch (e) { return erro(e); }
}

/** Publicação em lote, um produto por pedido (a tela mostra "3 de 12 produtos"). */
export async function publicarLoteAcao(produtoId: string): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  const { publicarAutomaticoML } = await import("./publicarML");
  const r = await publicarAutomaticoML(produtoId);
  if (r.ok) atualizarAnuncios();
  return r;
}

// ---------- sugestão de preço (catálogo com piso de margem): só com confirmação

export async function aplicarSugestaoAcao(id: string): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { aplicarSugestaoPreco } = await import("./anunciosML");
    const preco = await aplicarSugestaoPreco(id);
    return { ok: true, mensagem: `Preço alterado para ${reais(preco)}` };
  } catch (e) { return erro(e); }
}

// ---------- atendimento: perguntas, mensagens, reclamações

const atualizarAtendimento = () => { revalidatePath("/marketplaces/atendimento"); revalidatePath("/marketplaces"); };

export async function atualizarAtendimentoAcao(_: Resultado, _form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { sincronizarAtendimentoML } = await import("./atendimentoML");
    const r = await sincronizarAtendimentoML();
    atualizarAtendimento();
    if ("ignorado" in r) return { ok: false, mensagem: r.ignorado };
    return { ok: !r.erros.length, mensagem: r.erros.length ? r.erros.join(" · ") : "Atendimento atualizado" };
  } catch (e) { return erro(e); }
}

export async function responderPerguntaAcao(_: Resultado, form: FormData): Promise<Resultado> {
  const u = await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { responderPerguntaML } = await import("./atendimentoML");
    await responderPerguntaML(str(form.get("id")), str(form.get("texto")), u.nome);
    atualizarAtendimento();
    return { ok: true, mensagem: "Resposta publicada no Mercado Livre" };
  } catch (e) { return erro(e); }
}

export async function enviarMensagemAcao(_: Resultado, form: FormData): Promise<Resultado> {
  const u = await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { enviarMensagemML } = await import("./atendimentoML");
    await enviarMensagemML(str(form.get("pedidoId")), str(form.get("texto")), u.nome);
    atualizarAtendimento();
    return { ok: true, mensagem: "Mensagem enviada ao comprador" };
  } catch (e) { return erro(e); }
}

/** Confirmação da devolução proposta por uma reclamação: cancela a venda ou lança devolução + estorno. */
export async function devolverReclamacaoAcao(_: Resultado, form: FormData): Promise<Resultado> {
  const u = await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { devolverReclamacao } = await import("./atendimentoML");
    const r = await devolverReclamacao(str(form.get("id")), { id: u.id, nome: u.nome });
    atualizarAtendimento(); revalidatePath("/vendas");
    return { ok: true, mensagem: r.modo === "CANCELAR" ? `Venda nº ${r.vendaNumero} cancelada: estoque devolvido e conta a receber apagada` : `Devolução nº ${r.devolucao} lançada na venda nº ${r.vendaNumero}, com o estorno no Mercado Pago` };
  } catch (e) { return erro(e); }
}

export async function dispensarReclamacaoAcao(_: Resultado, form: FormData): Promise<Resultado> {
  const u = await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { dispensarReclamacao } = await import("./atendimentoML");
    await dispensarReclamacao(str(form.get("id")), u.nome, str(form.get("obs")));
    atualizarAtendimento();
    return { ok: true, mensagem: "Reclamação marcada como resolvida sem devolução no MXERP" };
  } catch (e) { return erro(e); }
}

// ---------- promoções, Ads e reputação

export async function atualizarExtrasAcao(_: Resultado, _form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { sincronizarExtrasML } = await import("./extrasML");
    const r = await sincronizarExtrasML();
    revalidatePath("/marketplaces/promocoes"); revalidatePath("/marketplaces/reputacao"); atualizarAnuncios();
    return { ok: !r.erros.length, mensagem: r.erros.length ? r.erros.join(" · ") : `Atualizado: ${r.promocoes?.itens ?? 0} oferta(s) de promoção${r.ads && !r.ads.semAds ? `, ${r.ads.anuncios} anúncio(s) com Mercado Ads` : ""}` };
  } catch (e) { return erro(e); }
}

/** Entrar ou sair de uma promoção: a tela mostra a margem no preço promocional e pede confirmação antes. */
export async function participarPromocaoAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { participarPromocaoML } = await import("./extrasML");
    const entrar = str(form.get("entrar")) === "1";
    const preco = str(form.get("preco")) ? numero(form.get("preco")) : null;
    await participarPromocaoML(str(form.get("id")), entrar, preco);
    revalidatePath("/marketplaces/promocoes");
    return { ok: true, mensagem: entrar ? "Anúncio incluído na promoção" : "Anúncio retirado da promoção" };
  } catch (e) { revalidatePath("/marketplaces/promocoes"); return erro(e); }
}

/** Margem no preço digitado para a promoção (a tela mostra antes de pedir a confirmação). */
export async function simularPromocaoAcao(id: string, preco: number): Promise<{ ok: boolean; mensagem: string; margemPct?: number; lucro?: number; margemMinima?: number }> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { simularPromocaoML } = await import("./extrasML");
    const m = await simularPromocaoML(id, preco);
    return m ? { ok: true, mensagem: "", ...m } : { ok: true, mensagem: "Anúncio sem produto ligado: não dá para calcular a margem." };
  } catch (e) { return erro(e); }
}
