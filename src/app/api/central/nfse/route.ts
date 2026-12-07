import { NextResponse } from "next/server";
import { autorizadoCentral, emitirNfseMensalidade, opcoesNfseCentral, type PedidoNfseCentral } from "@/lib/central/nfse";

/** Central de revenda (rede interna da VPS, Bearer CRON_SECRET): GET lista empresas e serviços; POST emite a NFS-e da mensalidade. */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!autorizadoCentral(req)) return NextResponse.json({ erro: "não autorizado" }, { status: 401 });
  return NextResponse.json(await opcoesNfseCentral());
}

export async function POST(req: Request) {
  if (!autorizadoCentral(req)) return NextResponse.json({ erro: "não autorizado" }, { status: 401 });
  try {
    return NextResponse.json(await emitirNfseMensalidade((await req.json()) as PedidoNfseCentral));
  } catch (e) {
    return NextResponse.json({ erro: e instanceof Error ? e.message : String(e) }, { status: 422 });
  }
}
