import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Prisma } from "@prisma/client";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const { semAcento, wherePalavras } = await import("@/lib/busca/palavras");

/**
 * Os índices de busca por texto (migração indices_desempenho) só servem se a expressão deles for IGUAL à que a
 * busca usa (semAcento, em src/lib/busca/palavras.ts). Se alguém mudar um lado e esquecer o outro, a busca continua
 * certa, mas volta a ler o cadastro inteiro a cada tecla, sem ninguém perceber. Estes testes percebem.
 */
const migracao = fs.readFileSync(path.join(__dirname, "../prisma/migrations/20261206040000_indices_desempenho/migration.sql"), "utf8");

/** Plano de uma consulta, proibindo a leitura da tabela inteira (o banco de teste é pequeno e ela ganharia sempre). */
async function plano(consulta: Prisma.Sql) {
  const linhas = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL enable_seqscan = off`);
    return tx.$queryRaw<{ "QUERY PLAN": string }[]>(Prisma.sql`EXPLAIN ${consulta}`);
  });
  return linhas.map((l) => l["QUERY PLAN"]).join("\n");
}

beforeAll(() => { execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "pipe" }); }, 120000);
afterAll(async () => { await prisma.$disconnect(); });

describe("índices de desempenho", () => {
  it("a expressão dos índices de busca é a mesma do semAcento", () => {
    for (const coluna of ["nome", "codigo", "gtin", "fantasia"]) {
      const expressao = semAcento(Prisma.raw(`"${coluna}"`)).sql;
      // dentro do EXECUTE '...' da migração as aspas simples vão dobradas
      expect(migracao, `índice da coluna ${coluna}`).toContain(`(${expressao.replace(/'/g, "''")})`);
    }
  });

  it("a busca por palavras usa os índices de texto de produto e de pessoa", async () => {
    const temTrgm = await prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int n FROM pg_extension WHERE extname = 'pg_trgm'`;
    if (!temTrgm[0].n) return; // banco sem a extensão: a migração segue sem os índices e a busca funciona como antes
    const produto = await plano(Prisma.sql`SELECT p.id FROM "Produto" p WHERE ${wherePalavras("conector rj45", [Prisma.sql`p.nome`, Prisma.sql`p.codigo`, Prisma.sql`p.gtin`])}`);
    for (const indice of ["Produto_nome_busca_idx", "Produto_codigo_busca_idx", "Produto_gtin_busca_idx"]) expect(produto).toContain(indice);
    const pessoa = await plano(Prisma.sql`SELECT p.id FROM "Pessoa" p WHERE ${wherePalavras("joão silva", [Prisma.sql`p.nome`, Prisma.sql`p.fantasia`])}`);
    for (const indice of ["Pessoa_nome_busca_idx", "Pessoa_fantasia_busca_idx"]) expect(pessoa).toContain(indice);
  });

  it("consultas escritas à mão casam com os índices de expressão (leitor de código de barras, data de saída da OS)", async () => {
    expect(await plano(Prisma.sql`SELECT id FROM "Produto" p WHERE lower(p.gtin) = ${"7890000000017"}`)).toContain("Produto_gtin_lower_idx");
    expect(await plano(Prisma.sql`SELECT id FROM "OrdemServico" o WHERE COALESCE(o.saida, o.entrada) >= ${new Date("2026-01-01")} AND COALESCE(o.saida, o.entrada) < ${new Date("2026-02-01")}`)).toContain("OrdemServico_saida_entrada_idx");
  });

  it("todo índice parcial ou de expressão da migração existe no banco", async () => {
    const nomes = [...migracao.matchAll(/CREATE INDEX (?:IF NOT EXISTS )?"+([A-Za-z_]+)"+/g)].map((m) => m[1]);
    expect(nomes.length).toBeGreaterThan(40);
    const noBanco = new Set((await prisma.$queryRaw<{ indexname: string }[]>`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`).map((i) => i.indexname));
    const temTrgm = (await prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int n FROM pg_extension WHERE extname = 'pg_trgm'`)[0].n > 0;
    for (const n of nomes) if (temTrgm || !n.endsWith("_busca_idx")) expect(noBanco.has(n), n).toBe(true);
  });
});
