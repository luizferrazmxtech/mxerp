import { prisma } from "./db";

/** O sistema do cliente responde? (rede interna da VPS: http://app-<slug>:3000; no PC, o MXERP da casa em CLIENTE_ZERO_URL) */
export async function noAr(c: { slug: string; interno?: boolean }): Promise<boolean | null> {
  const base = c.interno && process.env.CLIENTE_ZERO_URL ? process.env.CLIENTE_ZERO_URL : process.env.URL_SISTEMAS_MODELO?.replace("{slug}", c.slug);
  if (!base) return null;
  try {
    const r = await fetch(`${base}/api/saude`, { cache: "no-store", signal: AbortSignal.timeout(3000) });
    return r.ok;
  } catch { return false; }
}

/**
 * Cliente preso em "criando" com o sistema já no ar vira ATIVO. Acontece quando a criação foi interrompida (o
 * operador reiniciou no meio, como na Polimodas em 04/12) mas o sistema subiu depois: a tarefa ficava com erro,
 * o cadastro em "criando", a coluna Sistema vazia e as mensalidades não eram geradas (só saem para ATIVO).
 * Não mexe em quem tem pedido de criação ainda na fila ou executando.
 */
export async function conferirCriando() {
  const presos = await prisma.cliente.findMany({
    where: { situacao: "CRIANDO", tarefas: { none: { tipo: "CRIAR", situacao: { in: ["PENDENTE", "EXECUTANDO"] } } } },
    select: { id: true, slug: true, interno: true },
  });
  for (const c of presos) {
    if ((await noAr(c)) !== true) continue;
    const quando = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
    await prisma.$transaction([
      prisma.cliente.updateMany({ where: { id: c.id, situacao: "CRIANDO" }, data: { situacao: "ATIVO" } }),
      // a criação com erro de fato terminou: o sistema está no ar
      prisma.$executeRaw`UPDATE "Tarefa" SET situacao='OK', saida=coalesce(saida,'') || ${`\nConferido em ${quando}: o sistema está no ar. Criação concluída.`}
        WHERE "clienteId"=${c.id} AND tipo='CRIAR' AND situacao='ERRO'`,
    ]);
  }
}
