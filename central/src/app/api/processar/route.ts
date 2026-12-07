import { autorizadoCron } from "@/lib/auth";
import { processar } from "@/lib/faturas";
import { conferirCriando } from "@/lib/saude";

/** Chamado de hora em hora pelo agendador da VPS: baixa pagos, gera faturas, emite boletos, manda e-mails. */
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  if (!autorizadoCron(req)) return Response.json({ erro: "não autorizado" }, { status: 401 });
  // antes das faturas: cliente que saiu de "criando" já entra na cobrança desta rodada
  await conferirCriando().catch(() => {});
  return Response.json(await processar());
}
