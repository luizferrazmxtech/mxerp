import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

// cookies da "requisição": sessão do usuário logado e empresa escolhida no topo do menu
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined) }) }));

const { prisma } = await import("@/lib/db");
const { limparCacheLojas, empresasRestritas, filtrarPorEmpresas } = await import("@/lib/empresa/loja");
const { papelNaLoja, comPapelDaLoja } = await import("@/lib/auth/papelLoja");
const { limparCacheSessoes } = await import("@/lib/auth/sessao");

execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });

async function limpar() {
  jar.clear();
  await prisma.$executeRawUnsafe(`TRUNCATE "OrdemServico", "Venda", "Empresa", "Pessoa" CASCADE`);
  await prisma.$executeRawUnsafe(`DELETE FROM "Sessao" WHERE "usuarioId" IN (SELECT id FROM "Usuario" WHERE email LIKE 't-emp-%')`);
  await prisma.$executeRawUnsafe(`DELETE FROM "Usuario" WHERE email LIKE 't-emp-%'`);
  limparCacheLojas();
  limparCacheSessoes();
}
beforeEach(limpar);
afterAll(limpar);

async function cenario(lojas: (ids: string[]) => string[], papelPorLoja?: (ids: string[]) => Record<string, string>) {
  const a = await prisma.empresa.create({ data: { razaoSocial: "FLY AUTO 1", cnpj: "12965283000195", createdAt: new Date("2026-01-01") } });
  const b = await prisma.empresa.create({ data: { razaoSocial: "FLY AUTO 2", cnpj: "36130603000155", createdAt: new Date("2026-01-02") } });
  const ids = [a.id, b.id];
  const u = await prisma.usuario.create({ data: { nome: "T-VENDEDOR", email: `t-emp-${Math.random()}@x.test`, senhaHash: "x", papel: "OPERADOR", lojas: lojas(ids), papelPorLoja: papelPorLoja?.(ids) } });
  const token = `tok-${Math.random()}`;
  await prisma.sessao.create({ data: { tokenHash: createHash("sha256").update(token).digest("hex"), usuarioId: u.id, segundoFator: true, expira: new Date(Date.now() + 3600_000) } });
  const cli = await prisma.pessoa.create({ data: { nome: "CLIENTE", cliente: true } });
  // documentos criados sem usuário logado (rotina interna), um em cada empresa
  const osA = await prisma.ordemServico.create({ data: { numero: 1, clienteId: cli.id, empresaId: a.id } });
  const osB = await prisma.ordemServico.create({ data: { numero: 1, clienteId: cli.id, empresaId: b.id } });
  limparCacheLojas();
  jar.set("mxerp_sessao", token);
  return { a, b, u, osA, osB };
}

describe("usuário limitado a uma empresa", () => {
  it("regras puras: restrição e papel por empresa", () => {
    const todas = [{ id: "a", ativa: true }, { id: "b", ativa: true }, { id: "c", ativa: false }];
    expect(empresasRestritas(todas, [])).toBeNull();
    expect(empresasRestritas(todas, ["a", "b"])).toBeNull(); // todas as ativas = sem limite
    expect(empresasRestritas(todas, ["a"])).toEqual(["a"]);
    expect(filtrarPorEmpresas({ id: "x" }, ["a"])).toEqual({ id: "x", AND: [{ OR: [{ empresaId: { in: ["a"] } }, { empresaId: null }] }] });
    expect(papelNaLoja("OPERADOR", { a: "GERENTE" }, "a")).toBe("GERENTE");
    expect(papelNaLoja("OPERADOR", { a: "GERENTE" }, "b")).toBe("OPERADOR");
    expect(papelNaLoja("OPERADOR", { a: "INVENTADO" }, "a")).toBe("OPERADOR");
  });

  it("não lista nem abre por link a OS da outra empresa, mesmo com o cookie da outra", async () => {
    const { a, b, osA, osB } = await cenario((ids) => [ids[0]]);
    jar.set("mxerp_loja", b.id); // tentou escolher a empresa sem acesso: fica na dele
    expect((await prisma.ordemServico.findMany()).map((o) => o.id)).toEqual([osA.id]);
    expect(await prisma.ordemServico.findUnique({ where: { id: osB.id } })).toBeNull();
    expect(await prisma.ordemServico.findFirst({ where: { id: osB.id } })).toBeNull();
    expect(await prisma.ordemServico.findUnique({ where: { id: osA.id } })).not.toBeNull();
    expect(a.id).not.toBe(b.id);
  });

  it("usuário com todas as empresas continua abrindo o link da outra", async () => {
    const { a, osB } = await cenario(() => []);
    jar.set("mxerp_loja", a.id);
    expect((await prisma.ordemServico.findMany()).length).toBe(1);
    expect(await prisma.ordemServico.findUnique({ where: { id: osB.id } })).not.toBeNull();
  });

  it("papel muda com a empresa escolhida", async () => {
    const { a, b, u } = await cenario(() => [], (ids) => ({ [ids[1]]: "GERENTE" }));
    const lido = await prisma.usuario.findUniqueOrThrow({ where: { id: u.id } });
    expect((await comPapelDaLoja(lido, a.id)).papel).toBe("OPERADOR");
    expect((await comPapelDaLoja(lido, b.id)).papel).toBe("GERENTE");
    expect((await comPapelDaLoja(lido, b.id)).papelGeral).toBe("OPERADOR");
  });
});
