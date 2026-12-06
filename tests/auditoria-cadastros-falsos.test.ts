import { afterAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const { extensaoAuditoria } = await import("@/lib/auditoria/registro");
const { extensaoLoja, naLoja, LOJA_ATUAL, limparCacheLojas } = await import("@/lib/empresa/loja");

execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });

// a lista dos falsos é a mesma que ./vps/mxerp.sh auditoria-falsos usa na VPS
const LISTA = readFileSync("vps/scripts/auditoria-cadastros-falsos.sql", "utf8");
const marca = `T-AUD${Date.now()}`;
const base = new PrismaClient();
// ordem das extensões até 05/12/2026 (auditoria antes da loja): é ela que gravava os "Cadastrou…" falsos
const antigo = base.$extends(extensaoAuditoria(base)).$extends(extensaoLoja(base)) as unknown as PrismaClient;

/** Roda a lista da VPS e devolve os ids marcados como falsos (a visão temporária vive só dentro da transação). */
async function falsos(apagar = false) {
  return base.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(LISTA);
    const ids = (await tx.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM cadastros_falsos`)).map((x) => x.id);
    if (apagar) await tx.$executeRawUnsafe(`DELETE FROM "RegistroAuditoria" WHERE id IN (SELECT id FROM cadastros_falsos)`);
    await tx.$executeRawUnsafe(`DROP VIEW cadastros_falsos`);
    return ids;
  });
}
const doCadastro = (id: string) => base.registroAuditoria.findMany({ where: { entidadeId: id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

afterAll(async () => {
  const feitos = [
    ...(await base.formaPagamento.findMany({ where: { nome: { startsWith: marca } }, select: { id: true } })),
    ...(await base.contaBancaria.findMany({ where: { nome: { startsWith: marca } }, select: { id: true } })),
    ...(await base.categoriaFinanceira.findMany({ where: { nome: { startsWith: marca } }, select: { id: true } })),
  ].map((x) => x.id);
  await base.registroAuditoria.deleteMany({ where: { OR: [{ entidadeId: { in: feitos } }, { descricao: { contains: marca } }] } });
  await base.formaPagamento.deleteMany({ where: { nome: { startsWith: marca } } });
  await base.contaBancaria.deleteMany({ where: { nome: { startsWith: marca } } });
  await base.categoriaFinanceira.deleteMany({ where: { nome: { startsWith: marca } } });
  await base.empresa.deleteMany({ where: { razaoSocial: marca } });
  limparCacheLojas();
  await base.$disconnect();
});

describe("registros falsos de \"Cadastrou…\" na auditoria", () => {
  it("o erro antigo gravava um cadastro falso a cada conferência; a lista acha só os falsos e o resto fica", async () => {
    const emp = await base.empresa.create({ data: { razaoSocial: marca, cnpj: String(Date.now()).padStart(14, "9").slice(-14) } });
    limparCacheLojas();
    const conferir = (cliente: PrismaClient) => naLoja(emp.id, async () => {
      const forma = await cliente.formaPagamento.upsert({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: `${marca} Pix` } }, create: { nome: `${marca} Pix`, tPag: "17", diasPrazo: 0 }, update: {} });
      const conta = await cliente.contaBancaria.upsert({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: `${marca} Caixa` } }, create: { nome: `${marca} Caixa` }, update: {} });
      const cat = await cliente.categoriaFinanceira.upsert({ where: { empresaId_nome_tipo: { empresaId: LOJA_ATUAL, nome: `${marca} Tarifas`, tipo: "PAGAR" } }, create: { nome: `${marca} Tarifas`, tipo: "PAGAR", grupoDre: "DESPESA_OPERACIONAL" }, update: {} });
      return [forma.id, conta.id, cat.id];
    });

    // 1ª vez cria de verdade; as 3 seguintes só conferem, mas a ordem antiga gravava "Cadastrou…" de novo
    const ids = await conferir(antigo);
    for (let i = 0; i < 3; i++) expect(await conferir(antigo)).toEqual(ids);
    // uso normal depois: alteração de verdade e um cadastro que nasce e é excluído
    await naLoja(emp.id, () => prisma.contaBancaria.update({ where: { id: ids[1] }, data: { banco: "077" } }));
    const outra = await naLoja(emp.id, () => prisma.contaBancaria.create({ data: { nome: `${marca} Inter` } }));
    await naLoja(emp.id, () => prisma.contaBancaria.delete({ where: { id: outra.id } }));
    // hoje a conferência não grava nada
    expect(await conferir(prisma)).toEqual(ids);

    for (const id of ids) expect((await doCadastro(id)).filter((r) => r.acao === "CRIAR")).toHaveLength(4);
    const antes = await base.registroAuditoria.count();
    const achados = await falsos();
    const meus = await base.registroAuditoria.findMany({ where: { id: { in: achados }, entidadeId: { in: [...ids, outra.id] } } });
    expect(meus).toHaveLength(9); // 3 falsos de cada um dos 3 cadastros
    expect(meus.every((r) => r.acao === "CRIAR" && r.descricao.startsWith("Cadastrou"))).toBe(true);
    expect(await base.registroAuditoria.count()).toBe(antes); // listar não apaga

    await falsos(true);
    expect(await falsos()).toEqual([]);
    expect(await base.registroAuditoria.count()).toBe(antes - achados.length);
    // fica o cadastro verdadeiro (o primeiro), a alteração e a história inteira do que nasceu e foi excluído
    expect((await doCadastro(ids[0])).map((r) => r.acao)).toEqual(["CRIAR"]);
    expect((await doCadastro(ids[1])).map((r) => r.acao)).toEqual(["CRIAR", "ALTERAR"]);
    expect((await doCadastro(ids[2])).map((r) => r.acao)).toEqual(["CRIAR"]);
    expect((await doCadastro(outra.id)).map((r) => r.acao)).toEqual(["CRIAR", "EXCLUIR"]);
  });

  it("não toca em outros cadastros nem em registros sem cadastro ligado", async () => {
    const quando = new Date();
    const linha = (entidade: string, entidadeId: string | null, acao: string, seg: number) =>
      base.registroAuditoria.create({ data: { entidade, entidadeId, acao, descricao: `Cadastrou ${marca}`, createdAt: new Date(quando.getTime() + seg * 1000) } });
    const pessoa = [await linha("Pessoa", `${marca}-p`, "CRIAR", 0), await linha("Pessoa", `${marca}-p`, "CRIAR", 1)];
    const lote = [await linha("FormaPagamento", null, "CRIAR", 0), await linha("FormaPagamento", null, "CRIAR", 1)];
    // cadastro que já existia antes da auditoria: a primeira linha é uma alteração; o "Cadastrou" que vem depois é falso
    const velho = [await linha("ContaBancaria", `${marca}-c`, "ALTERAR", 0), await linha("ContaBancaria", `${marca}-c`, "CRIAR", 1)];
    const achados = new Set(await falsos());
    expect([...pessoa, ...lote, velho[0]].some((r) => achados.has(r.id))).toBe(false);
    expect(achados.has(velho[1].id)).toBe(true);
  });
});
