import { prisma } from "@/lib/db";
import { versaoAtual } from "@/lib/versao";

/**
 * Usado pela VPS para saber se o sistema subiu e alcança o banco, e pela Central para mostrar a versão de cada
 * cliente (sem login, não mostra dado nenhum: só o commit e o PR, que são os mesmos para todos os clientes).
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const versao = versaoAtual();
  try {
    await prisma.$queryRaw`select 1`;
    return Response.json({ ok: true, versao });
  } catch {
    return Response.json({ ok: false, versao }, { status: 503 });
  }
}
