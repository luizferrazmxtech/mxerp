import { NextResponse } from "next/server";
import { autorizadoCentral, nfseParaCentral } from "@/lib/central/nfseCasa";

/** Configuração de NFS-e de uma empresa (ex.: VFX) para a Central emitir as notas das mensalidades. Só com o CRON_SECRET. */
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  if (!autorizadoCentral(req)) return NextResponse.json({ erro: "não autorizado" }, { status: 401 });
  try {
    const { cnpj } = (await req.json()) as { cnpj?: string };
    if (!cnpj) return NextResponse.json({ erro: "informe o CNPJ" }, { status: 400 });
    return NextResponse.json(await nfseParaCentral(cnpj), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ erro: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
