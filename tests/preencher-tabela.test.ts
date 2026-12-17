import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const { preencherTabela, situacaoDaTabela } = await import("@/lib/itens/preencherTabela");

let base = "", alvo = "", a = "", b = "", c = "";
const NOMES = ["Teste base preencher", "Teste alvo preencher"];
const valor = async (produtoId: string, tipoValorId = alvo) => {
  const v = await prisma.produtoValor.findUnique({ where: { produtoId_tipoValorId: { produtoId, tipoValorId } } });
  return v ? { valor: Number(v.valor), lucro: Number(v.lucroUtilizado) } : null;
};
async function limpar() {
  const tipos = await prisma.tipoValor.findMany({ where: { nome: { in: NOMES } }, select: { id: true } });
  await prisma.produtoValor.deleteMany({ where: { tipoValorId: { in: tipos.map((t) => t.id) } } });
  await prisma.tipoValor.deleteMany({ where: { id: { in: tipos.map((t) => t.id) } } });
}

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});
afterAll(limpar);

beforeEach(async () => {
  await limpar();
  await prisma.$executeRawUnsafe(`TRUNCATE "HistoricoValor","ProdutoValor","Produto" CASCADE`);
  base = (await prisma.tipoValor.create({ data: { nome: NOMES[0], lucro: 50 } })).id;
  alvo = (await prisma.tipoValor.create({ data: { nome: NOMES[1], lucro: 80, uso: "PARCELADO" } })).id;
  a = (await prisma.produto.create({ data: { codigo: "PA", nome: "PRODUTO A", unidade: "UN", custo: 50, precoVenda: 100 } })).id;
  b = (await prisma.produto.create({ data: { codigo: "PB", nome: "PRODUTO B", unidade: "UN", custo: 10, despesasAcessorias: 2, precoVenda: 19.9 } })).id;
  c = (await prisma.produto.create({ data: { codigo: "PC", nome: "PRODUTO SEM VALOR NA BASE", unidade: "UN", custo: 5, precoVenda: 9 } })).id;
  await prisma.produtoValor.createMany({ data: [{ produtoId: a, tipoValorId: base, valor: 100 }, { produtoId: b, tipoValorId: base, valor: 19.9 }] });
});

describe("preencher os valores dos produtos numa tabela", () => {
  it("tabela nova = outra tabela + 8%, com lucro calculado e histórico; produto sem valor na origem fica de fora", async () => {
    expect(await situacaoDaTabela(alvo)).toEqual({ produtos: 3, comValor: 0 });
    const n = await preencherTabela(alvo, { base, percentual: 8, soVazios: true }, null);
    expect(n).toBe(2);
    expect(await valor(a)).toEqual({ valor: 108, lucro: 116 });
    // 19,90 + 8% = 21,49; custo final 12 (custo + despesas acessórias)
    expect(await valor(b)).toEqual({ valor: 21.49, lucro: 79.08 });
    expect(await valor(c)).toBeNull();
    expect(await situacaoDaTabela(alvo)).toEqual({ produtos: 3, comValor: 2 });
    const hist = await prisma.historicoValor.findMany({ where: { produtoId: a } });
    expect(hist).toHaveLength(1);
    expect(hist[0]).toMatchObject({ campo: NOMES[1] });
    expect([Number(hist[0].anterior), Number(hist[0].novo)]).toEqual([0, 108]);
    // a tabela de origem não muda
    expect((await valor(a, base))?.valor).toBe(100);
  });

  it("só vazios preserva quem já tem valor; desmarcado recalcula todos; desconto usa percentual negativo", async () => {
    await prisma.produtoValor.create({ data: { produtoId: a, tipoValorId: alvo, valor: 150 } });
    expect(await preencherTabela(alvo, { base, percentual: 10, soVazios: true }, null)).toBe(1);
    expect((await valor(a))?.valor).toBe(150);
    expect((await valor(b))?.valor).toBe(21.89);
    expect(await preencherTabela(alvo, { base, percentual: -5, soVazios: false }, null)).toBe(2);
    expect((await valor(a))?.valor).toBe(95);
    expect((await valor(b))?.valor).toBe(18.91);
    // repetir a mesma conta não muda nada (nem enche o histórico)
    expect(await preencherTabela(alvo, { base, percentual: -5, soVazios: false }, null)).toBe(0);
  });

  it("a partir do custo usa o lucro da própria tabela, em todos os produtos", async () => {
    expect(await preencherTabela(alvo, { base: "CUSTO", percentual: 0, soVazios: true }, null)).toBe(3);
    expect(await valor(a)).toEqual({ valor: 90, lucro: 80 });
    expect((await valor(b))?.valor).toBe(21.6);
    expect((await valor(c))?.valor).toBe(9);
  });

  it("origem padrão: produto sem linha na tabela vale pelo preço de venda; e recusa conta sem sentido", async () => {
    const eraPadrao = (await prisma.tipoValor.findMany({ where: { padrao: true }, select: { id: true } })).map((t) => t.id);
    await prisma.tipoValor.updateMany({ where: { padrao: true }, data: { padrao: false } });
    await prisma.tipoValor.update({ where: { id: base }, data: { padrao: true } });
    try {
      expect(await preencherTabela(alvo, { base, percentual: 10, soVazios: true }, null)).toBe(3);
      expect((await valor(c))?.valor).toBe(9.9);
    } finally {
      await prisma.tipoValor.update({ where: { id: base }, data: { padrao: false } });
      await prisma.tipoValor.updateMany({ where: { id: { in: eraPadrao } }, data: { padrao: true } });
    }
    await expect(preencherTabela(alvo, { base: alvo, percentual: 10, soVazios: true }, null)).rejects.toThrow("Escolha a tabela");
    await expect(preencherTabela(alvo, { base, percentual: -100, soVazios: true }, null)).rejects.toThrow("Percentual inválido");
  });

  it("tabela só de uma empresa: preenche os produtos disponíveis nela, não os que são só de outra", async () => {
    await prisma.tipoValor.update({ where: { id: alvo }, data: { lojas: ["emp_x"] } });
    await prisma.produto.update({ where: { id: a }, data: { lojas: ["emp_x", "emp_y"] } });
    await prisma.produto.update({ where: { id: b }, data: { lojas: ["emp_y"] } });
    expect(await situacaoDaTabela(alvo)).toEqual({ produtos: 2, comValor: 0 });
    // A é das duas empresas, C não tem empresa marcada (vale em todas), B é só da outra
    expect(await preencherTabela(alvo, { base: "CUSTO", percentual: 0, soVazios: true }, null)).toBe(2);
    expect(await valor(a)).not.toBeNull();
    expect(await valor(b)).toBeNull();
    expect(await valor(c)).not.toBeNull();
    expect(await situacaoDaTabela(alvo)).toEqual({ produtos: 2, comValor: 2 });
  });
});
