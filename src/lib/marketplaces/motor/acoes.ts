"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { exigirUsuario } from "@/lib/auth/atual";
import { prisma } from "@/lib/db";
import type { Resultado } from "../acoes";
import { CANAIS, doCanal, ehCanalMotor, noCanal, type CanalMotor } from "./canais";

const erro = (e: unknown) => ({ ok: false, mensagem: e instanceof Error ? e.message : String(e) });
const str = (x: FormDataEntryValue | null) => String(x ?? "").trim();
const numero = (x: FormDataEntryValue | null) => { const t = str(x); return Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t); };
const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function canalDe(x: FormDataEntryValue | string | null): CanalMotor {
  const c = String(x ?? "");
  if (!ehCanalMotor(c)) throw new Error("Marketplace desconhecido");
  return c;
}
const atualizar = (canal: CanalMotor) => {
  const b = `/marketplaces/${CANAIS[canal].slug}`;
  for (const p of ["/marketplaces", b, `${b}/anuncios`, `${b}/publicar`, `${b}/atendimento`, `${b}/promocoes`]) revalidatePath(p);
};
/** Canal de um registro (anúncio, pedido, devolução, promoção) que vem pelo id. */
async function canalDoAnuncio(id: string) { return canalDe((await prisma.anuncioMarketplace.findUniqueOrThrow({ where: { id }, select: { canal: true } })).canal); }

// ---------- configuração e conexão (só o administrador)

export async function salvarConfigCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN"]);
  try {
    const canal = canalDe(form.get("canal"));
    const { salvarConfig } = await import("./motor");
    await salvarConfig(canal, {
      ativo: form.get("ativo") === "on", clientId: str(form.get("clientId")), segredo: str(form.get("segredo")), extra: str(form.get("extra")), redirectUri: str(form.get("redirectUri")),
      empresaId: str(form.get("empresaId")), contaBancariaId: str(form.get("contaBancariaId")), situacaoVendaId: str(form.get("situacaoVendaId")),
      formaPagamentoId: str(form.get("formaPagamentoId")), canalVenda: str(form.get("canalVenda")), importarDesde: str(form.get("importarDesde")),
      cancelarAuto: form.get("cancelarAuto") === "on", sincronizarAuto: form.get("sincronizarAuto") === "on",
      impostoPct: str(form.get("impostoPct")), embalagemCusto: str(form.get("embalagemCusto")), outrosCustosPct: str(form.get("outrosCustosPct")),
      margemMinimaPct: str(form.get("margemMinimaPct")), sincronizarEstoque: form.get("sincronizarEstoque") === "on",
      diasLiberacao: str(form.get("diasLiberacao")), faixas: String(form.get("faixas") ?? ""), tarifaExtraItem: str(form.get("tarifaExtraItem")),
      avisoNumeros: str(form.get("avisoNumeros")), avisoAtendimento: form.get("avisoAtendimento") === "on", avisoDiario: form.get("avisoDiario") === "on",
    });
    atualizar(canal);
    return { ok: true, mensagem: `Configuração ${doCanal(CANAIS[canal])} salva` };
  } catch (e) { return erro(e); }
}

export async function irParaAutorizacaoCanalAcao(form: FormData) {
  await exigirUsuario(["ADMIN"]);
  const canal = canalDe(form.get("canal"));
  const { linkAutorizacao } = await import("./motor");
  let url: string;
  try { url = await linkAutorizacao(canal); } catch (e) { redirect(`/marketplaces/${CANAIS[canal].slug}?erro=${encodeURIComponent(e instanceof Error ? e.message : String(e))}`); }
  redirect(url);
}

export async function conectarCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN"]);
  try {
    const canal = canalDe(form.get("canal"));
    const { conectar } = await import("./motor");
    const c = await conectar(canal, str(form.get("codigo")));
    atualizar(canal);
    return { ok: true, mensagem: `Loja ${c.contaNome} conectada. Clique em "Sincronizar agora" para trazer os pedidos.` };
  } catch (e) { return erro(e); }
}

export async function desconectarCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN"]);
  try {
    const canal = canalDe(form.get("canal"));
    const { desconectar } = await import("./motor");
    await desconectar(canal);
    atualizar(canal);
    return { ok: true, mensagem: "Loja desconectada" };
  } catch (e) { return erro(e); }
}

// ---------- pedidos

export async function sincronizarCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const canal = canalDe(form.get("canal"));
    const { sincronizar, textoResumo } = await import("./motor");
    const r = await sincronizar(canal);
    atualizar(canal);
    if ("ignorado" in r) return { ok: false, mensagem: `Nada feito: ${r.ignorado}` };
    return { ok: !r.erros.length, mensagem: textoResumo(r) };
  } catch (e) { return erro(e); }
}

export async function reprocessarPedidoCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { reprocessarPedido } = await import("./motor");
    const id = str(form.get("id"));
    const r = await reprocessarPedido(id);
    revalidatePath("/marketplaces");
    const depois = await prisma.pedidoMarketplace.findUniqueOrThrow({ where: { id } });
    return { ok: r.etapa !== "ERRO", mensagem: depois.erro ?? "Pedido atualizado" };
  } catch (e) { revalidatePath("/marketplaces"); return erro(e); }
}

// ---------- anúncios

export async function vincularAnuncioCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const id = str(form.get("id"));
    const canal = await canalDoAnuncio(id);
    const { vincularAnuncio } = await import("./motor");
    const r = await vincularAnuncio(id, str(form.get("codigo")));
    atualizar(canal);
    return { ok: true, mensagem: str(form.get("codigo")) ? `Anúncio ligado${r.reprocessados ? `; ${r.reprocessados} pedido(s) viraram venda` : ""}` : "Vínculo removido" };
  } catch (e) { return erro(e); }
}

export async function importarAnunciosCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const canal = canalDe(form.get("canal"));
    const { importarAnuncios } = await import("./anuncios");
    const r = await importarAnuncios(canal);
    atualizar(canal);
    return { ok: true, mensagem: `${r.anuncios} anúncio(s) trazido(s) ${doCanal(CANAIS[canal])}, ${r.ligados} ligado(s) a produto` };
  } catch (e) { return erro(e); }
}

/** Lista para a análise feita um a um na tela (com a barra "12 de 80 anúncios"). */
export async function anunciosParaAnalisarCanalAcao(canalTxt: string): Promise<string[]> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  const canal = canalDe(canalTxt);
  const { importarAnuncios } = await import("./anuncios");
  await importarAnuncios(canal);
  const lista = await prisma.anuncioMarketplace.findMany({ where: { canal, status: { in: ["active", "paused"] } }, select: { id: true }, orderBy: { anuncioId: "asc" } });
  return lista.map((a) => a.id);
}

export async function analisarUmAnuncioCanalAcao(id: string): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const canal = await canalDoAnuncio(id);
    const { analisarAnuncios } = await import("./anuncios");
    const r = await analisarAnuncios(canal, { ids: [id] });
    if (r.erros.length) return { ok: false, mensagem: r.erros[0] };
    await prisma.integracaoMarketplace.update({ where: { id: canal }, data: { ultimaAnaliseEm: new Date(), ultimaAnaliseMsg: "Análise feita pela tela" } });
    return { ok: true, mensagem: "Analisado" };
  } catch (e) { return erro(e); }
}

export async function enviarEstoqueCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const canal = canalDe(form.get("canal"));
    const { sincronizarEstoque } = await import("./anuncios");
    const r = await sincronizarEstoque(canal, { forcar: true });
    atualizar(canal);
    if ("ignorado" in r) return { ok: false, mensagem: r.ignorado };
    return { ok: !r.erros.length, mensagem: `${r.enviados} de ${r.conferidos} anúncio(s) com estoque enviado${r.erros.length ? `. Erros: ${r.erros.slice(0, 2).join(" · ")}` : ""}` };
  } catch (e) { return erro(e); }
}

export async function alterarPrecoCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  const id = str(form.get("id"));
  try {
    const canal = await canalDoAnuncio(id);
    const { alterarAnuncio } = await import("./anuncios");
    const preco = numero(form.get("preco"));
    await alterarAnuncio(id, { preco });
    atualizar(canal);
    return { ok: true, mensagem: `Preço alterado para ${reais(preco)} ${noCanal(CANAIS[canal])}` };
  } catch (e) { revalidatePath("/marketplaces"); return erro(e); }
}

export async function pausarAnuncioCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  const id = str(form.get("id"));
  try {
    const canal = await canalDoAnuncio(id);
    const { alterarAnuncio } = await import("./anuncios");
    const status = str(form.get("status")) === "active" ? "active" : "paused";
    await alterarAnuncio(id, { status });
    atualizar(canal);
    return { ok: true, mensagem: status === "active" ? "Anúncio reativado" : "Anúncio pausado" };
  } catch (e) { return erro(e); }
}

export async function aplicarSugestaoCanalAcao(id: string): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { aplicarSugestao } = await import("./anuncios");
    const preco = await aplicarSugestao(id);
    return { ok: true, mensagem: `Preço alterado para ${reais(preco)}` };
  } catch (e) { return erro(e); }
}

// ---------- publicação

export async function categoriasCanalAcao(canalTxt: string, titulo: string) {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { sugerirCategorias } = await import("./anuncios");
    return { ok: true as const, lista: await sugerirCategorias(canalDe(canalTxt), titulo) };
  } catch (e) { return { ok: false as const, mensagem: e instanceof Error ? e.message : String(e) }; }
}

export async function atributosCanalAcao(canalTxt: string, categoriaId: string) {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { atributosCategoria } = await import("./anuncios");
    return { ok: true as const, lista: await atributosCategoria(canalDe(canalTxt), categoriaId) };
  } catch (e) { return { ok: false as const, mensagem: e instanceof Error ? e.message : String(e) }; }
}

export async function publicarCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const canal = canalDe(form.get("canal"));
    const { publicarProduto } = await import("./anuncios");
    const atributos: Record<string, string> = {};
    for (const [k, v] of form.entries()) if (k.startsWith("attr_")) atributos[k.slice(5)] = String(v);
    const a = await publicarProduto(canal, {
      produtoId: str(form.get("produtoId")), titulo: str(form.get("titulo")), categoriaId: str(form.get("categoriaId")),
      preco: numero(form.get("preco")), quantidade: numero(form.get("quantidade")), descricao: String(form.get("descricao") ?? ""), atributos,
    });
    atualizar(canal);
    return { ok: true, mensagem: `Publicado: ${a.anuncioId}. ${CANAIS[canal].nome} ainda revisa o anúncio antes de ficar no ar.` };
  } catch (e) { return erro(e); }
}

/** Uma publicação do lote (a tela chama um por um, com a barra de progresso). O canal vem junto: "TIKTOK:idDoProduto". */
export async function publicarLoteCanalAcao(item: string): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  const [c, produtoId] = item.split(":");
  const canal = canalDe(c);
  const { publicarAutomatico } = await import("./anuncios");
  const r = await publicarAutomatico(canal, produtoId);
  if (r.ok) atualizar(canal);
  return r;
}

// ---------- atendimento

export async function atualizarAtendimentoCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const canal = canalDe(form.get("canal"));
    const { sincronizarAtendimento } = await import("./atendimento");
    const r = await sincronizarAtendimento(canal);
    atualizar(canal);
    if ("ignorado" in r) return { ok: false, mensagem: r.ignorado };
    return { ok: !r.erros.length, mensagem: r.erros.length ? r.erros.join(" · ") : `Atualizado: ${r.devolucoes} devolução(ões)/cancelamento(s)${r.chat ? ". Chat indisponível para o app" : `, ${r.mensagens} conversa(s) não lida(s)`}` };
  } catch (e) { return erro(e); }
}

export async function responderAvaliacaoCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  const u = await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { responderAvaliacao } = await import("./atendimento");
    await responderAvaliacao(str(form.get("id")), str(form.get("texto")), u.nome);
    revalidatePath("/marketplaces");
    return { ok: true, mensagem: "Resposta publicada" };
  } catch (e) { return erro(e); }
}

export async function enviarMensagemCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { enviarMensagem } = await import("./atendimento");
    await enviarMensagem(str(form.get("pedidoId")), str(form.get("texto")));
    revalidatePath("/marketplaces");
    return { ok: true, mensagem: "Mensagem enviada ao comprador" };
  } catch (e) { return erro(e); }
}

export async function devolverCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  const u = await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { devolver } = await import("./atendimento");
    const r = await devolver(str(form.get("id")), { id: u.id, nome: u.nome });
    revalidatePath("/marketplaces"); revalidatePath("/vendas");
    return { ok: true, mensagem: r.modo === "CANCELAR" ? `Venda nº ${r.vendaNumero} cancelada: estoque devolvido e conta a receber apagada` : `Devolução nº ${r.devolucao} lançada na venda nº ${r.vendaNumero}, com o estorno na conta do marketplace` };
  } catch (e) { return erro(e); }
}

export async function aceitarDevolucaoCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  const u = await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { aceitarDevolucao } = await import("./atendimento");
    await aceitarDevolucao(str(form.get("id")), u.nome);
    revalidatePath("/marketplaces");
    return { ok: true, mensagem: "Aceita no marketplace. Agora confirme a devolução da venda no MXERP" };
  } catch (e) { return erro(e); }
}

export async function dispensarDevolucaoCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  const u = await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { dispensarDevolucao } = await import("./atendimento");
    await dispensarDevolucao(str(form.get("id")), u.nome, str(form.get("obs")));
    revalidatePath("/marketplaces");
    return { ok: true, mensagem: "Marcada como resolvida sem devolução no MXERP" };
  } catch (e) { return erro(e); }
}

// ---------- promoções

export async function atualizarPromocoesCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const canal = canalDe(form.get("canal"));
    const { sincronizarPromocoes } = await import("./extras");
    const r = await (await import("@/lib/empresa/loja")).naLoja((await prisma.integracaoMarketplace.findUnique({ where: { id: canal }, select: { empresaId: true } }))?.empresaId ?? null, () => sincronizarPromocoes(canal));
    atualizar(canal);
    return { ok: true, mensagem: `Atualizado: ${r} produto(s) em promoção` };
  } catch (e) { return erro(e); }
}

/** Margem no preço digitado para a promoção (a tela mostra antes de pedir a confirmação). */
export async function simularPromocaoCanalAcao(anuncioRefId: string, preco: number): Promise<{ ok: boolean; mensagem: string; margemPct?: number; lucro?: number; margemMinima?: number }> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { margemNoPreco } = await import("./extras");
    return { ok: true, mensagem: "", ...(await margemNoPreco(anuncioRefId, preco)) };
  } catch (e) { return erro(e); }
}

export async function criarPromocaoCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const id = str(form.get("id"));
    const canal = await canalDoAnuncio(id);
    const { criarPromocao } = await import("./extras");
    const dia = (k: string, fim = false) => { const v = str(form.get(k)); if (!v) throw new Error("Informe o início e o fim da promoção"); return new Date(`${v}T${fim ? "23:59:00" : "00:00:00"}-03:00`); };
    const r = await criarPromocao({ anuncioRefId: id, preco: numero(form.get("preco")), inicio: dia("inicio"), fim: dia("fim", true), nome: str(form.get("nome")), limite: numero(form.get("limite")) || 0 });
    atualizar(canal);
    return { ok: true, mensagem: `Promoção criada (nº ${r.promocaoId}), começa em ${r.inicio.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" })}` };
  } catch (e) { return erro(e); }
}

export async function sairPromocaoCanalAcao(_: Resultado, form: FormData): Promise<Resultado> {
  await exigirUsuario(["ADMIN", "GERENTE"]);
  try {
    const { sairPromocao } = await import("./extras");
    await sairPromocao(str(form.get("id")));
    revalidatePath("/marketplaces");
    return { ok: true, mensagem: "Produto retirado da promoção" };
  } catch (e) { return erro(e); }
}
