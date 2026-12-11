import type { Metadata } from "next";
import { prisma } from "@/lib/db";
import { numeroDaNota } from "@/lib/fiscal/numeroNota";
import { todasAsLojas } from "@/lib/empresa/loja";

/**
 * Nome dos documentos ao imprimir/salvar em PDF (o navegador sugere o <title> da página e,
 * no PDF do boleto, o filename do Content-Disposition). Padrão pedido pelo Luiz (25/11/2026):
 *   "OS 7097 - NOME DO CLIENTE", "Venda 123 - NOME DO CLIENTE",
 * Notas e boletos: ver nomeNota e nomeBoleto (padrão de 10/12/2026).
 */

/** Tira caracteres que o Windows não aceita em nome de arquivo e espaços repetidos. */
export function limparNome(s: string) {
  return s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim();
}

const compor = (tipo: string, numero: number | string, nome?: string | null) =>
  limparNome([`${tipo} ${numero}`, nome?.trim()].filter(Boolean).join(" - "));

/** Metadata com título absoluto (sem o " · MXTECH" do layout), que vira o nome do PDF. */
const titulo = (t: string | null, padrao: string): Metadata => ({ title: { absolute: t ?? padrao } });

type Chave = { id?: string; token?: string };
const onde = (k: Chave) => (k.id ? { id: k.id } : { token: k.token! });

export async function nomeOs(k: Chave) {
  const o = await prisma.ordemServico.findUnique({ where: onde(k), select: { numero: true, cliente: { select: { nome: true } } } }).catch(() => null);
  return o ? compor("OS", o.numero, o.cliente?.nome) : null;
}
export async function nomeVenda(k: Chave) {
  const v = await prisma.venda.findUnique({ where: onde(k), select: { numero: true, cliente: { select: { nome: true } } } }).catch(() => null);
  return v ? compor("Venda", v.numero, v.cliente?.nome) : null;
}
export async function nomeOrcamento(k: Chave) {
  const o = await prisma.orcamento.findUnique({ where: onde(k), select: { numero: true, cliente: { select: { nome: true } } } }).catch(() => null);
  return o ? compor("Orçamento", o.numero, o.cliente?.nome) : null;
}
export async function nomeCompra(id: string) {
  const c = await prisma.compra.findUnique({ where: { id }, select: { numero: true, fornecedor: { select: { nome: true } } } }).catch(() => null);
  return c ? compor("Compra", c.numero, c.fornecedor?.nome) : null;
}

export const tituloOs = async (k: Chave, padrao = "Imprimir OS") => titulo(await nomeOs(k), padrao);
export const tituloVenda = async (k: Chave, padrao = "Imprimir venda") => titulo(await nomeVenda(k), padrao);
export const tituloOrcamento = async (k: Chave, padrao = "Imprimir orçamento") => titulo(await nomeOrcamento(k), padrao);
export const tituloCompra = async (id: string) => titulo(await nomeCompra(id), "Imprimir compra");

/** Tipo da nota no nome do arquivo: NFE, NFCE ou NFSE. */
const siglaNota = (modelo: string) => (modelo === "NFSE" ? "NFSE" : modelo === "NFCE" ? "NFCE" : "NFE");

/** Venda/OS de origem (de qualquer empresa do grupo: a NFS-e da VFX cita a OS da MXTECH). */
async function documentoDeOrigem(origemTipo: string | null | undefined, origemId: string | null | undefined) {
  if (!origemId || (origemTipo !== "OS" && origemTipo !== "VENDA")) return null;
  const sel = { numero: true, empresaId: true, cliente: { select: { nome: true } } } as const;
  const d = await todasAsLojas(() => (origemTipo === "OS"
    ? prisma.ordemServico.findUnique({ where: { id: origemId }, select: sel })
    : prisma.venda.findUnique({ where: { id: origemId }, select: sel }))).catch(() => null);
  return d ? { rotulo: `${origemTipo === "OS" ? "OS" : "VENDA"} ${d.numero}`, empresaId: d.empresaId, cliente: d.cliente?.nome ?? null } : null;
}

/**
 * Nome do PDF da nota (sem a extensão), padrão do Luiz (10/12/2026):
 *   "OS 7050 - NFSE_311 - NOME DO CLIENTE", "VENDA 123 - NFE_6933 - NOME DO CLIENTE".
 * A nota da VFX gerada por OS da MXTECH usa o número da OS de origem. Sem venda/OS: "NFE_6933 - CLIENTE".
 */
export async function nomeNota(notaId: string) {
  const n = await prisma.notaFiscal.findUnique({
    where: { id: notaId }, select: { modelo: true, numero: true, numeroNfse: true, origemTipo: true, origemId: true, destinatarioNome: true },
  }).catch(() => null);
  if (!n) return null;
  const doc = await documentoDeOrigem(n.origemTipo, n.origemId);
  const cliente = doc?.cliente?.trim() || n.destinatarioNome?.trim();
  return limparNome([doc?.rotulo, `${siglaNota(n.modelo)}_${numeroDaNota(n)}`, cliente].filter(Boolean).join(" - "));
}

/**
 * Nome do PDF do boleto (sem a extensão), padrão do Luiz (10/12/2026):
 *   "OS 7050 - BOLETO SERVIÇOS - NFSE 311", "VENDA 123 - BOLETO PEÇAS - NFE 6933" (+ " - Parcela 02 de 04" se parcelado).
 * PEÇAS/SERVIÇOS vem da nota da conta (NF-e/NFC-e = peças, NFS-e = serviços). Sem nota, conta de outra empresa do
 * grupo que a da OS/venda é a dos serviços (VFX); senão fica só "BOLETO". O nº interno do boleto não entra (PR #113).
 */
export async function nomeBoleto(boletoId: string) {
  const b = await prisma.boleto.findUnique({
    where: { id: boletoId },
    select: { lancamento: { select: { empresaId: true, parcela: true, totalParcelas: true, origemTipo: true, origemId: true, pessoa: { select: { nome: true } } } } },
  });
  if (!b) return null;
  const l = b.lancamento;
  const doc = await documentoDeOrigem(l?.origemTipo, l?.origemId);
  let notas: { modelo: string; numero: number; numeroNfse: number | null }[] = [];
  if (l?.origemTipo && l.origemId) {
    const todas = await todasAsLojas(() => prisma.notaFiscal.findMany({
      where: { origemTipo: l.origemTipo!, origemId: l.origemId!, status: { in: ["AUTORIZADA", "ENVIADA"] }, ambiente: "PRODUCAO" },
      select: { numero: true, numeroNfse: true, modelo: true, empresaId: true }, orderBy: { numero: "asc" },
    }));
    // OS com serviços faturados por outra empresa: a conta de cada empresa cita a nota dela
    const daEmpresa = todas.filter((n) => n.empresaId === l.empresaId);
    notas = daEmpresa.length ? daEmpresa : todas;
  }
  const pecas = notas.some((n) => n.modelo !== "NFSE");
  const servicos = notas.some((n) => n.modelo === "NFSE") || (!notas.length && !!doc?.empresaId && !!l?.empresaId && doc.empresaId !== l.empresaId);
  const boleto = `BOLETO${pecas && servicos ? " PEÇAS E SERVIÇOS" : pecas ? " PEÇAS" : servicos ? " SERVIÇOS" : ""}`;
  const partes = doc ? [doc.rotulo, boleto] : [boleto, l?.pessoa?.nome?.trim()];
  for (const t of new Set(notas.map((n) => `${siglaNota(n.modelo)} ${numeroDaNota(n)}`))) partes.push(t);
  if (l && l.totalParcelas > 1) partes.push(parcelaPorExtenso(l.parcela, l.totalParcelas));
  return limparNome(partes.filter(Boolean).join(" - "));
}

/** "Parcela 03 de 05": a barra de "3/5" vira espaço no Windows, e o zero à esquerda deixa a lista de arquivos em ordem. */
export function parcelaPorExtenso(parcela: number, total: number) {
  const casas = Math.max(2, String(total).length);
  return `Parcela ${String(parcela).padStart(casas, "0")} de ${String(total).padStart(casas, "0")}`;
}

/** Content-Disposition do PDF com o nome acentuado (filename*) e um reserva só ASCII (filename). */
export function disposicao(nome: string, modo: "inline" | "attachment" = "inline") {
  return disposicaoArquivo(`${nome}.pdf`, modo);
}

/** Content-Disposition de qualquer arquivo (nome já com a extensão). */
export function disposicaoArquivo(arquivo: string, modo: "inline" | "attachment" = "inline") {
  const ascii = arquivo.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
  return `${modo}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(arquivo)}`;
}
