import { NextResponse } from "next/server";
import { autorizadoCentral, danfseParaCentral } from "@/lib/central/nfseCasa";

/** DANFSe (PDF) de uma NFS-e da Central, montado com o logo da emissora como os do MXERP. Só com o CRON_SECRET. */
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  if (!autorizadoCentral(req)) return NextResponse.json({ erro: "não autorizado" }, { status: 401 });
  try {
    const { cnpj, xml, cancelada } = (await req.json()) as { cnpj?: string; xml?: string; cancelada?: boolean };
    if (!cnpj || !xml) return NextResponse.json({ erro: "informe o CNPJ e o XML" }, { status: 400 });
    const pdf = await danfseParaCentral(cnpj, xml, !!cancelada);
    return new Response(new Uint8Array(pdf), { headers: { "Content-Type": "application/pdf" } });
  } catch (e) {
    return NextResponse.json({ erro: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
