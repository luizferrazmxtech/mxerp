import { NextResponse } from "next/server";
import { autorizadoCentral, pdfNfseMensalidade } from "@/lib/central/nfse";

/** DANFSe (PDF) da NFS-e de uma mensalidade da Central. */
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ faturaId: string }> }) {
  if (!autorizadoCentral(req)) return NextResponse.json({ erro: "não autorizado" }, { status: 401 });
  try {
    const d = await pdfNfseMensalidade((await params).faturaId);
    if (!d) return NextResponse.json({ erro: "nota não encontrada" }, { status: 404 });
    return new NextResponse(new Uint8Array(d.pdf), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${d.nome}"` } });
  } catch (e) {
    return NextResponse.json({ erro: e instanceof Error ? e.message : String(e) }, { status: 422 });
  }
}
