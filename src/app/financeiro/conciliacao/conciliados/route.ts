import { usuarioAtual } from "@/lib/auth/atual";
import { PARTE_DO_MES, conciliadasDoMes, ehMes, linhaConciliada } from "@/lib/financeiro/conciliados";

export const dynamic = "force-dynamic";

/**
 * Próxima parte das linhas conciliadas de um mês (aba Conciliados com mês escolhido). A tela traz a primeira parte
 * pronta e pede o resto aqui, mostrando o progresso, em vez de esperar o mês inteiro numa resposta só.
 */
export async function GET(req: Request) {
  const u = await usuarioAtual();
  if (!u) return Response.json({ erro: "Faça login de novo." }, { status: 401 });
  if (u.papel !== "ADMIN" && u.papel !== "GERENTE") return Response.json({ erro: "Sem permissão." }, { status: 403 });
  const q = new URL(req.url).searchParams;
  const mes = q.get("mes");
  const depois = q.get("depois");
  if (!ehMes(mes) || !depois || depois.length > 40) return Response.json({ erro: "Pedido inválido." }, { status: 400 });
  const linhas = await conciliadasDoMes({ mes, conta: q.get("conta") || undefined, depois, quantas: PARTE_DO_MES });
  return Response.json({ linhas: linhas.map(linhaConciliada), acabou: linhas.length < PARTE_DO_MES }, { headers: { "Cache-Control": "no-store" } });
}
