import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const { limparCacheLojas } = await import("@/lib/empresa/loja");
const { completarProdutosOrcamentosGc, itensDaApi } = await import("@/lib/migracao/orcamentosGcApi");

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

let mx = "", cli = "", sit = "";
beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "Empresa","Orcamento","Produto","Pessoa","Servico","Sequencia" CASCADE`);
  limparCacheLojas();
  mx = (await prisma.empresa.create({ data: { razaoSocial: "MXTECH LTDA", nomeFantasia: "MXTECH", cnpj: "12965283000195" } })).id;
  limparCacheLojas();
  cli = (await prisma.pessoa.create({ data: { nome: "CONDOMINIO PARQUE" } })).id;
  sit = (await prisma.situacaoOrcamento.findFirstOrThrow()).id;
});

/** API falsa do Gestão Click: duas páginas de orçamentos. */
function apiFalsa(paginas: unknown[][]) {
  const chamadas: string[] = [];
  const buscar = async (url: string, init: RequestInit) => {
    chamadas.push(url);
    expect((init.headers as Record<string, string>)["access-token"]).toBe("A");
    const p = Number(new globalThis.URL(url).searchParams.get("pagina"));
    return new Response(JSON.stringify({ code: 200, status: "success", meta: { total_paginas: paginas.length, pagina_atual: p }, data: paginas[p - 1] ?? [] }), { status: 200 });
  };
  return { buscar, chamadas };
}

describe("completar produtos dos orçamentos pela API do Gestão Click", () => {
  it("lê produtos aninhados ou planos", () => {
    expect(itensDaApi({ produtos: [{ produto: { nome_produto: "Cam", quantidade: "8", valor_venda: "919.00", valor_total: "7352.00", detalhes: "" } }] }))
      .toEqual([{ nome: "Cam", detalhes: null, quantidade: 8, valorUnit: 919, desconto: 0, subtotal: 7352 }]);
    expect(itensDaApi({ produtos: [{ nome: "Cabo", quantidade: 915, valor_unitario: "2,98" }] })[0].subtotal).toBeCloseTo(2726.7);
  });

  it("completa só os orçamentos migrados sem produto, sem mexer no total nem duplicar", async () => {
    const cam = await prisma.produto.create({ data: { codigo: "1", nome: "SEG - CAMERA IP BULLET", precoVenda: 919 } });
    const servico = await prisma.servico.create({ data: { codigo: "S1", nome: "INSTALAÇÃO CFTV", preco: 200 } });
    const sem = await prisma.orcamento.create({ data: { numero: 6592, idLegado: "orcamento:6592", empresaId: mx, tipo: "SERVICO", data: new Date(), clienteId: cli, situacaoId: sit, totalServicos: 400, total: 8152 + 400,
      servicos: { create: [{ ordem: 1, servicoId: servico.id, quantidade: 2, valorUnit: 200, subtotal: 400 }] } } });
    const comProduto = await prisma.orcamento.create({ data: { numero: 6593, idLegado: "orcamento:6593", empresaId: mx, data: new Date(), clienteId: cli, situacaoId: sit, totalProdutos: 919, total: 919,
      produtos: { create: [{ ordem: 1, produtoId: cam.id, quantidade: 1, valorUnit: 919, subtotal: 919 }] } } });
    await prisma.orcamento.create({ data: { numero: 7000, empresaId: mx, data: new Date(), clienteId: cli, situacaoId: sit, total: 50 } }); // feito no MXERP: nunca é tocado
    await prisma.orcamento.create({ data: { numero: 6594, idLegado: "orcamento:6594", empresaId: mx, data: new Date(), clienteId: cli, situacaoId: sit, total: 100 } }); // não está na API

    const { buscar, chamadas } = apiFalsa([
      [{ codigo: "6592", produtos: [
        { produto: { nome_produto: "SEG - CAMERA IP BULLET", quantidade: "8", valor_venda: "919.00", valor_total: "7352.00" } },
        { produto: { nome_produto: "PRODUTO EXCLUIDO NO GC", quantidade: "1", valor_venda: "800.00", valor_total: "800.00" } },
      ] }],
      [{ codigo: "6593", produtos: [{ produto: { nome_produto: "OUTRO", quantidade: "1", valor_venda: "1", valor_total: "1" } }] }],
    ]);

    const sim = await completarProdutosOrcamentosGc({ empresaId: mx, acesso: "A", secreto: "B", simular: true, buscar, pausaMs: 0 });
    expect(sim).toMatchObject({ semProdutos: 2, achadosNaApi: 1, completados: 1, itens: 2, naoAchados: [6594], diferentes: [] });
    expect(await prisma.orcamentoItem.count({ where: { orcamentoId: sem.id } })).toBe(0);
    expect(chamadas).toHaveLength(2);

    const r = await completarProdutosOrcamentosGc({ empresaId: mx, acesso: "A", secreto: "B", simular: false, buscar, pausaMs: 0 });
    expect(r.completados).toBe(1);
    const o = await prisma.orcamento.findUniqueOrThrow({ where: { id: sem.id }, include: { produtos: { include: { produto: true }, orderBy: { ordem: "asc" } }, servicos: true } });
    expect(o.produtos.map((p) => [p.produto.nome, Number(p.quantidade), Number(p.subtotal)])).toEqual([["SEG - CAMERA IP BULLET", 8, 7352], ["PRODUTO EXCLUIDO NO GC", 1, 800]]);
    expect(o.produtos[0].produtoId).toBe(cam.id);
    expect(o.produtos[1].produto.ativo).toBe(false);
    expect(Number(o.totalProdutos)).toBe(8152);
    expect(Number(o.total)).toBe(8552);
    expect(o.tipo).toBe("PRODUTO");
    expect(o.servicos).toHaveLength(1);
    expect(await prisma.orcamentoItem.count({ where: { orcamentoId: comProduto.id } })).toBe(1);

    // de novo: nada duplica
    const r2 = await completarProdutosOrcamentosGc({ empresaId: mx, acesso: "A", secreto: "B", simular: false, buscar, pausaMs: 0 });
    expect(r2.completados).toBe(0);
    expect(await prisma.orcamentoItem.count({ where: { orcamentoId: sem.id } })).toBe(2);
  });

  it("avisa quando o Gestão Click recusa os tokens", async () => {
    await prisma.orcamento.create({ data: { numero: 1, idLegado: "orcamento:1", empresaId: mx, data: new Date(), clienteId: cli, situacaoId: sit, total: 10 } });
    const buscar = async () => new Response("{}", { status: 401 });
    await expect(completarProdutosOrcamentosGc({ empresaId: mx, acesso: "x", secreto: "y", simular: true, buscar, pausaMs: 0 })).rejects.toThrow(/tokens/);
  });
});
