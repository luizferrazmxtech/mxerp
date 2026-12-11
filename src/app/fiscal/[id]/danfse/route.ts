import { usuarioAtual } from "@/lib/auth/atual";
import { danfseDaNota } from "@/lib/fiscal/danfse";
import { disposicao, nomeNota } from "@/lib/documentos/nomeArquivo";

/** DANFSe da NFS-e: o do MXERP (leiaute nacional com o logo da emissora) ou, com ?oficial=1, o PDF do portal nacional baixado com o certificado da emissora. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await usuarioAtual())) return new Response("Faça login", { status: 401 });
  const { id } = await params;
  try {
    const q = new URL(req.url).searchParams;
    const d = await danfseDaNota(id, { oficial: q.get("oficial") === "1" });
    const baixar = q.get("baixar");
    return new Response(new Uint8Array(d.pdf), {
      headers: {
        "Content-Type": "application/pdf", "Content-Disposition": await nomeDoPdf(id, d.nome, baixar ? "attachment" : "inline"), "Cache-Control": "no-store",
        "X-Danfse": d.oficial ? "oficial" : `simplificado: ${encodeURIComponent(d.motivo ?? "")}`,
      },
    });
  } catch (e) {
    return new Response((e as Error).message, { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
}

/** "OS 7050 - NFSE_311 - CLIENTE" (ver nomeNota); se não der, o nome antigo do DANFSe. */
async function nomeDoPdf(id: string, antigo: string, modo: "inline" | "attachment") {
  return disposicao((await nomeNota(id).catch(() => null)) ?? antigo.replace(/\.pdf$/, ""), modo);
}
