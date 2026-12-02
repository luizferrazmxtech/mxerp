import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const { naLoja } = await import("@/lib/empresa/loja");
const ns = await import("@/lib/fiscal/ncmSugestao");

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

let semNcm = "", cabo = "";
beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "NotaFiscal","VendaItem","Venda","OsItemProduto","OrdemServico","Produto","Pessoa","Empresa" CASCADE`);
  cabo = (await prisma.produto.create({ data: {
    codigo: "CB1", nome: "CABO HDMI 2.0 5 METROS", ncm: "8544.42.00", cest: "1200100", origem: 2, cfopInterno: "5405", cfopExterno: "6404", csosn: "500", cstPis: "49", cstCofins: "49",
  } })).id;
  await prisma.produto.create({ data: { codigo: "CB2", nome: "CABO HDMI 1,5 METRO", ncm: "85444200", cfopInterno: "5405", csosn: "500" } });
  await prisma.produto.create({ data: { codigo: "CV1", nome: "CONVERSOR HDMI PARA VGA", ncm: "85176259", csosn: "102" } });
  await prisma.produto.create({ data: { codigo: "MS1", nome: "MOUSE SEM FIO", ncm: "84716053" } });
  await prisma.produto.create({ data: { codigo: "CB3", nome: "CABO HDMI ANTIGO", ncm: "8544" } }); // NCM incompleto não serve
  semNcm = (await prisma.produto.create({ data: { codigo: "2025263221144", nome: "CABO HDMI 10 METROS 4K", ncm: null } })).id;
});

describe("produto sem NCM na nota", () => {
  it("semelhança dá peso ao tipo do produto (primeira palavra)", () => {
    expect(ns.semelhanca("CABO HDMI 10 METROS", "CABO HDMI 5 METROS")).toBeGreaterThan(0.6);
    expect(ns.semelhanca("CABO HDMI 10 METROS", "CONVERSOR HDMI VGA")).toBeLessThan(0.3);
    expect(ns.semelhanca("CABO HDMI", "MOUSE SEM FIO")).toBe(0);
  });

  it("sugere NCM e dados fiscais de produtos parecidos, um por conjunto de dados", async () => {
    const s = await ns.sugerirFiscal("CABO HDMI 10 METROS 4K", semNcm);
    expect(s.map((x) => x.codigo)).toEqual(["CB1", "CB2"]);
    expect(s[0]).toMatchObject({ ncm: "85444200", cest: "1200100", csosn: "500", cfopInterno: "5405", origem: 2, usadoEm: 2 });
  });

  it("lista os produtos da venda sem NCM (sem itens avulsos) e o Usar copia os dados fiscais", async () => {
    const cli = await prisma.pessoa.create({ data: { nome: "Cliente", cliente: true } });
    const avulso = await prisma.produto.create({ data: { codigo: "ITEM-AVULSO", nome: "Item avulso" } });
    const v = await prisma.venda.create({ data: { numero: 1, clienteId: cli.id, situacao: "CONCLUIDA", total: 30, itens: { create: [
      { produtoId: semNcm, quantidade: 1, valorUnit: 10, subtotal: 10 },
      { produtoId: cabo, quantidade: 1, valorUnit: 10, subtotal: 10 },
      { produtoId: avulso.id, descricao: "Serviço avulso", quantidade: 1, valorUnit: 10, subtotal: 10 },
    ] } } });
    const lista = await ns.produtosSemNcm("VENDA", v.id);
    expect(lista.map((p) => p.codigo)).toEqual(["2025263221144"]);
    expect(lista[0].sugestoes[0].produtoId).toBe(cabo);

    await ns.copiarFiscal(semNcm, cabo);
    const p = await prisma.produto.findUniqueOrThrow({ where: { id: semNcm } });
    expect(p).toMatchObject({ ncm: "85444200", cest: "1200100", origem: 2, cfopExterno: "6404", csosn: "500", cstPis: "49", nome: "CABO HDMI 10 METROS 4K" });
    expect(await ns.produtosSemNcm("VENDA", v.id)).toEqual([]);
  });

  it("NCM digitado precisa ter 8 dígitos", async () => {
    await expect(ns.definirNcm(semNcm, "8544")).rejects.toThrow(/8 dígitos/);
    await ns.definirNcm(semNcm, "8544.42.00");
    expect((await prisma.produto.findUniqueOrThrow({ where: { id: semNcm } })).ncm).toBe("85444200");
  });

  it("não sugere produto que não aparece na empresa atual", async () => {
    const a = await prisma.empresa.create({ data: { razaoSocial: "MXTECH TESTE LTDA", cnpj: "12345678000195" } });
    const b = await prisma.empresa.create({ data: { razaoSocial: "VFX INFO SERVICE LTDA", cnpj: "36130603000155" } });
    await prisma.produto.update({ where: { id: cabo }, data: { lojas: [b.id] } });
    const s = await naLoja(a.id, () => ns.sugerirFiscal("CABO HDMI 10 METROS 4K", semNcm));
    expect(s.map((x) => x.codigo)).toEqual(["CB2"]);
  });
});
