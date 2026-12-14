import { prisma } from "@/lib/db";
import { conferirLink } from "@/lib/seguranca/segredos";

/**
 * Foto de produto por link assinado, para marketplaces que baixam a imagem pelo endereço (Magalu). Público (sem
 * login), mas só abre com a assinatura gerada pelo servidor para aquela foto.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; assinatura: string }> }) {
  const { id, assinatura } = await params;
  const nome = assinatura.replace(/\.[a-z]+$/i, "");
  if (!conferirLink("foto-produto", id, nome)) return new Response("não encontrado", { status: 404 });
  const f = await prisma.anexo.findUnique({ where: { id }, select: { entidade: true, tipo: true, dados: true } });
  if (!f || f.entidade !== "FOTO_PRODUTO") return new Response("não encontrado", { status: 404 });
  return new Response(new Uint8Array(f.dados), { headers: { "Content-Type": f.tipo || "image/jpeg", "Cache-Control": "public, max-age=86400" } });
}
