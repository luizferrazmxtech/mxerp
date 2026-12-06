import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { estadoDeTodos, resumir, zerarEmTodos } from "@/lib/desempenho/medidor";

/**
 * Tempo real de cada tela desde que o sistema subiu (./vps/mxerp.sh diagnostico). Com ?zerar=1 recomeça a contagem.
 *   curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/desempenho
 */
export async function GET(req: Request) {
  const segredo = process.env.CRON_SECRET;
  if (!segredo || req.headers.get("authorization") !== `Bearer ${segredo}`) return NextResponse.json({ erro: "não autorizado" }, { status: 401 });
  const empresas = await prisma.empresa.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, nomeFantasia: true, razaoSocial: true } }).catch(() => []);
  const nomes = new Map(empresas.map((e) => [e.id, e.nomeFantasia || e.razaoSocial]));
  // sem empresa escolhida, o sistema usa a primeira cadastrada
  if (empresas[0]) nomes.set("", `${empresas[0].nomeFantasia || empresas[0].razaoSocial} (padrão)`);
  // com mais de um processo no cliente, soma os números de todos
  const r = resumir(await estadoDeTodos(), nomes, 60);
  if (new URL(req.url).searchParams.get("zerar") === "1") zerarEmTodos();
  return NextResponse.json(r);
}
