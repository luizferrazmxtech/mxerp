import { prisma } from "@/lib/db";
import { danfsePdf, nomeNota } from "@/lib/notas";

/** PDF (DANFSe do portal nacional) e XML da NFS-e de uma mensalidade. Só admin (o middleware exige login em /api). */
export const dynamic = "force-dynamic";
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; tipo: string }> }) {
  const { id, tipo } = await params;
  const n = await prisma.notaServico.findUnique({ where: { id } });
  if (!n || !n.chave) return new Response("NFS-e não encontrada ou não autorizada", { status: 404 });
  if (tipo === "xml") {
    if (!n.xml) return new Response("XML não disponível", { status: 404 });
    return new Response(n.xml, { headers: { "Content-Type": "application/xml; charset=utf-8", "Content-Disposition": `attachment; filename="${nomeNota(n)}.xml"` } });
  }
  if (tipo !== "pdf") return new Response("Tipo inválido", { status: 404 });
  try {
    const pdf = await danfsePdf(n.id);
    return new Response(new Uint8Array(pdf), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${nomeNota(n)}.pdf"` } });
  } catch (e) {
    return new Response(`DANFSe indisponível: ${e instanceof Error ? e.message : String(e)}`, { status: 503 });
  }
}
