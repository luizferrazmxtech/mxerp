import { adminAtual } from "@/lib/auth";
import { pdfNfse } from "@/lib/nfse";

/** PDF da NFS-e da mensalidade (baixado do MXERP da MXTECH). */
export const dynamic = "force-dynamic";
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await adminAtual())) return new Response("não autorizado", { status: 401 });
  const n = await pdfNfse((await params).id).catch(() => null);
  if (!n) return new Response("Nota não encontrada no MXERP", { status: 404 });
  return new Response(new Uint8Array(n.pdf), { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${n.nome}"` } });
}
