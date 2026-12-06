import { prisma } from "@/lib/db";

/**
 * Erros de senha e de código no banco (tabela TentativaLogin): o bloqueio vale para todos os processos do cliente e
 * continua depois de reiniciar o sistema. Antes ficava na memória e zerava a cada atualização.
 * SQL direto: o contador grava mesmo com o sistema em "só leitura" e não entra na auditoria.
 */
export const JANELA_MS = 15 * 60_000;

export class BloqueioLogin extends Error {}

/** Lança BloqueioLogin se alguma chave passou do limite dentro dos 15 minutos. */
export async function conferirBloqueio(chaves: { k: string; max: number }[]) {
  const linhas = await prisma.$queryRaw<{ chave: string; n: number }[]>`
    SELECT chave, n FROM "TentativaLogin" WHERE chave = ANY(${chaves.map((c) => c.k)}) AND ate > now()`;
  for (const { k, max } of chaves) {
    const l = linhas.find((x) => x.chave === k);
    if (l && l.n >= max) throw new BloqueioLogin("Muitas tentativas. Espere 15 minutos e tente de novo.");
  }
}

/** Conta um erro em cada chave (a janela de 15 minutos recomeça a cada erro). */
export async function contarFalhas(chaves: string[]) {
  const ate = new Date(Date.now() + JANELA_MS);
  for (const k of chaves) {
    await prisma.$executeRaw`
      INSERT INTO "TentativaLogin" (chave, n, ate) VALUES (${k}, 1, ${ate})
      ON CONFLICT (chave) DO UPDATE SET n = CASE WHEN "TentativaLogin".ate > now() THEN "TentativaLogin".n + 1 ELSE 1 END, ate = EXCLUDED.ate`;
  }
}

/** Acertou: zera as chaves e aproveita para tirar as vencidas há mais de um dia. */
export async function limparFalhas(chaves: string[]) {
  await prisma.$executeRaw`DELETE FROM "TentativaLogin" WHERE chave = ANY(${chaves}) OR ate < now() - interval '1 day'`;
}
