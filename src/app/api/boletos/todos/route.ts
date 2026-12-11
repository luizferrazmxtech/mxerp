import JSZip from "jszip";
import { prisma } from "@/lib/db";
import { usuarioAtual } from "@/lib/auth/atual";
import { todasAsLojas } from "@/lib/empresa/loja";
import { disposicaoArquivo, nomeBoleto } from "@/lib/documentos/nomeArquivo";
import { ATIVOS, pdfBoleto } from "@/lib/financeiro/boletos";

const texto = (m: string, status: number) => new Response(m, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

/**
 * Todos os boletos em aberto de uma OS ou venda num .zip, um PDF por parcela com o nome padrão
 * ("OS 7050 - BOLETO SERVIÇOS - NFSE 311 - Parcela 03 de 05"). Inclui as contas das outras empresas do grupo
 * (serviços da OS da MXTECH faturados pela VFX). ?tipo=OS|VENDA&id=...
 */
export async function GET(req: Request) {
  if (!(await usuarioAtual())) return texto("Faça login", 401);
  const q = new URL(req.url).searchParams;
  const tipo = q.get("tipo") === "VENDA" ? "VENDA" : "OS";
  const id = q.get("id") ?? "";
  const doc = await (tipo === "OS"
    ? prisma.ordemServico.findUnique({ where: { id }, select: { numero: true } })
    : prisma.venda.findUnique({ where: { id }, select: { numero: true } }));
  if (!doc) return texto(`${tipo === "OS" ? "OS" : "Venda"} não encontrada`, 404);
  const contas = await todasAsLojas(() => prisma.lancamento.findMany({
    where: { origemTipo: tipo, origemId: id, pagoEm: null },
    select: { parcela: true, vencimento: true, boletos: { orderBy: { createdAt: "desc" }, select: { id: true, situacao: true, seuNumero: true } } },
    orderBy: [{ parcela: "asc" }, { vencimento: "asc" }],
  }));
  const boletos = contas.map((c) => c.boletos.find((b) => ATIVOS.includes(b.situacao))).filter((b) => !!b);
  if (!boletos.length) return texto("Nenhum boleto em aberto para baixar", 404);

  const zip = new JSZip();
  const erros: string[] = [];
  const usados = new Set<string>();
  for (const b of boletos) { // um por vez: o Inter limita as chamadas
    const nome = (await nomeBoleto(b.id).catch(() => null)) ?? `Boleto ${b.seuNumero}`;
    try {
      const pdf = await pdfBoleto(b.id);
      let arquivo = `${nome}.pdf`;
      for (let i = 2; usados.has(arquivo); i++) arquivo = `${nome} (${i}).pdf`;
      usados.add(arquivo);
      zip.file(arquivo, pdf);
    } catch (e) {
      erros.push(`${nome}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (!usados.size) return texto(`Não foi possível baixar os boletos:\n${erros.join("\n")}`, 502);
  if (erros.length) zip.file("LEIA - boletos que faltaram.txt", `Estes boletos não vieram do Inter; baixe de novo daqui a pouco:\r\n${erros.join("\r\n")}\r\n`);
  const conteudo = await zip.generateAsync({ type: "uint8array" });
  const nomeZip = `${tipo === "OS" ? "OS" : "VENDA"} ${doc.numero} - BOLETOS.zip`;
  return new Response(new Uint8Array(conteudo), { headers: { "Content-Type": "application/zip", "Content-Disposition": disposicaoArquivo(nomeZip, "attachment"), "Cache-Control": "no-store" } });
}
