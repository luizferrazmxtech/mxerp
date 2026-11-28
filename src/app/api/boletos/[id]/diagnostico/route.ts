import { exigirUsuario } from "@/lib/auth/atual";
import { diagnosticoBoleto } from "@/lib/financeiro/boletos";

/** Diagnóstico do boleto (só ADMIN): gravado, corpo enviado ao Inter e consulta crua no Inter. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  await exigirUsuario(["ADMIN"]);
  const { id } = await params;
  try {
    return Response.json(await diagnosticoBoleto(id));
  } catch (e) {
    return Response.json({ erro: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
