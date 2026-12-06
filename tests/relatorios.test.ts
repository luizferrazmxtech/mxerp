import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const rel = await import("@/lib/relatorios/relatorios");
const painel = await import("@/lib/relatorios/painel");
const loja = await import("@/lib/empresa/loja");
const { garantirPadroes, categoria } = await import("@/lib/financeiro/padroes");

const per = { de: new Date("2026-10-01T00:00:00Z"), ate: new Date("2026-10-31T00:00:00Z") };
let cli: string, cli2: string, vend: string, tec: string, pA: string, pB: string, sv: string;

beforeAll(() => execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" }));

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "Lancamento","VendaItem","VendaItemServico","Venda","OsItemProduto","OsItemServico","OsHistorico","OrdemServico","Produto","Servico","Pessoa","Usuario","CategoriaFinanceira","FormaPagamento","ContaBancaria" CASCADE`);
  cli = (await prisma.pessoa.create({ data: { nome: "Condomínio Azul" } })).id;
  cli2 = (await prisma.pessoa.create({ data: { nome: "Padaria" } })).id;
  vend = (await prisma.usuario.create({ data: { nome: "Ana Vendas", vendedor: true, comissao: 5, liberacaoComissao: "PARCIAL" } })).id;
  tec = (await prisma.usuario.create({ data: { nome: "Bruno Técnico", tecnico: true, comissao: 10, liberacaoComissao: "ULTIMA_PARCELA" } })).id;
  pA = (await prisma.produto.create({ data: { codigo: "CAM", nome: "Câmera", precoVenda: 300 } })).id;
  pB = (await prisma.produto.create({ data: { codigo: "CABO", nome: "Cabo", precoVenda: 10 } })).id;
  sv = (await prisma.servico.create({ data: { codigo: "INST", nome: "Instalação", preco: 200 } })).id;
  await prisma.$transaction((tx) => garantirPadroes(tx));
});

async function dados() {
  // venda: 2 câmeras (custo 150) + 10 cabos (custo 4) = 700, desconto geral 70 (10%)
  const v = await prisma.venda.create({ data: { numero: 1, clienteId: cli, vendedorId: vend, situacao: "CONCLUIDA", data: new Date("2026-10-05T15:00:00Z"), desconto: 70, total: 630,
    itens: { create: [{ produtoId: pA, quantidade: 2, valorUnit: 300, custoUnit: 150, subtotal: 600 }, { produtoId: pB, quantidade: 10, valorUnit: 10, custoUnit: 4, subtotal: 100 }] } } });
  // venda cancelada não entra
  await prisma.venda.create({ data: { numero: 2, clienteId: cli2, situacao: "CANCELADA", data: new Date("2026-10-06T15:00:00Z"), total: 300, itens: { create: [{ produtoId: pA, quantidade: 1, valorUnit: 300, custoUnit: 150, subtotal: 300 }] } } });
  // OS do técnico (sem vendedor): 1 câmera + instalação = 500
  const o = await prisma.ordemServico.create({ data: { numero: 10, clienteId: cli2, tecnicoId: tec, situacao: "CONCLUIDA", entrada: new Date("2026-10-10T12:00:00Z"), saida: new Date("2026-10-12T12:00:00Z"), previsao: new Date("2026-10-11T12:00:00Z"), total: 500,
    produtos: { create: [{ produtoId: pA, quantidade: 1, valorUnit: 300, custoUnit: 150, subtotal: 300 }] }, servicos: { create: [{ servicoId: sv, valorUnit: 200, subtotal: 200 }] },
    historico: { create: [
      { descricao: "aberta", situacao: "Em aberto", createdAt: new Date("2026-10-10T12:00:00Z") },
      { descricao: "andamento", situacao: "Em andamento", createdAt: new Date("2026-10-11T00:00:00Z") },
      { descricao: "concluída", situacao: "Concluída", createdAt: new Date("2026-10-12T12:00:00Z") },
    ] } } });
  const cat = await prisma.$transaction((tx) => categoria(tx, "Venda de produtos", "RECEBER"));
  const l = (origemTipo: "VENDA" | "OS", origemId: string, parcela: number, valor: number, pago: boolean) =>
    prisma.lancamento.create({ data: { tipo: "RECEBER", descricao: "x", categoriaId: cat.id, valor, vencimento: new Date("2026-10-30T00:00:00Z"), competencia: new Date("2026-10-05T00:00:00Z"), parcela, totalParcelas: 2, origemTipo, origemId, pagoEm: pago ? new Date("2026-10-30T00:00:00Z") : null, valorPago: pago ? valor : null } });
  await l("VENDA", v.id, 1, 315, true); await l("VENDA", v.id, 2, 315, false);
  await l("OS", o.id, 1, 250, true); await l("OS", o.id, 2, 250, false);
  return { v, o };
}

describe("relatórios", () => {
  it("lucro com desconto geral rateado, por documento e por produto", async () => {
    await dados();
    const r = await rel.relatorioLucro(per, "documento");
    expect(r.totais).toMatchObject({ documentos: 2, receita: 1130, custo: 490, lucro: 640, produtos: 930, servicos: 200 });
    expect(r.linhas.map((l) => [l.rotulo, l.receita, l.custo])).toEqual([["Venda nº 1", 630, 340], ["OS nº 10", 500, 150]]);
    // a OS 10 tinha previsão para 11/10 e saiu em 12/10: um dia depois; a venda não tem prazo
    expect(r.linhas.map((l) => l.prazo)).toEqual([undefined, { base: "previsao", dias: 1, concluida: true }]);
    expect(r.prazo).toEqual({ os: 1, atrasadas: 1, mediaDias: 1, maiorDias: 1 });
    const p = await rel.relatorioLucro(per, "produto");
    expect(p.linhas[0]).toMatchObject({ rotulo: "Câmera", quantidade: 3, receita: 840, custo: 450, documentos: 2 });
    const c = await rel.relatorioLucro(per, "cliente");
    expect(c.linhas.map((l) => l.rotulo)).toEqual(["Condomínio Azul", "Padaria"]);
  });

  it("curva ABC classifica pelo critério escolhido", async () => {
    await dados();
    const v = await rel.curvaAbc(per, "produtos", "valor");
    expect(v.linhas.map((l) => [l.rotulo, l.classe])).toEqual([["Câmera", "A"], ["Cabo", "B"]]);
    const q = await rel.curvaAbc(per, "produtos", "quantidade");
    expect(q.linhas[0].rotulo).toBe("Cabo");
    expect(rel.classificarAbc([{ base: 50 }, { base: 30 }, { base: 10 }, { base: 6 }, { base: 4 }]).map((l) => l.classe)).toEqual(["A", "A", "B", "B", "C"]);
  });

  it("comissões: proporcional ao recebido e integral só na última parcela", async () => {
    await dados();
    const r = await rel.relatorioComissoes(per);
    const ana = r.find((f) => f.nome === "Ana Vendas")!;
    expect(ana).toMatchObject({ base: 630, comissao: 31.5, liberada: 15.75 });
    const bruno = r.find((f) => f.nome === "Bruno Técnico")!;
    expect(bruno).toMatchObject({ base: 500, comissao: 50, liberada: 0 });
    await prisma.lancamento.updateMany({ where: { origemTipo: "OS" }, data: { pagoEm: new Date("2026-10-31T00:00:00Z") } });
    expect((await rel.relatorioComissoes(per)).find((f) => f.nome === "Bruno Técnico")!.liberada).toBe(50);
  });

  it("tempo das OS por situação e técnico", async () => {
    await dados();
    const r = await rel.tempoOs(per);
    expect(r.resumo).toMatchObject({ os: 1, mediaHoras: 48, atrasadas: 1 });
    expect(r.situacoes.map((s) => [s.situacao, s.horas])).toEqual([["Em andamento", 36], ["Em aberto", 12]]);
    expect(r.tecnicos[0]).toMatchObject({ tecnico: "Bruno Técnico", os: 1 });
    expect(rel.duracao(50.5)).toBe("2 d 2 h");
  });

  it("tempo por situação: lançamentos repetidos, sem situação, e depois da saída", async () => {
    await dados();
    const t = (h: number) => new Date(Date.UTC(2026, 9, 20, 8 + h));
    await prisma.ordemServico.create({ data: { numero: 11, clienteId: cli, tecnicoId: tec, situacao: "FATURADA", entrada: t(0), saida: t(10), total: 0,
      historico: { create: [
        { descricao: "aberta", situacao: "Em aberto", createdAt: t(0) },
        { descricao: "anotação na mesma situação", situacao: "Em aberto", createdAt: t(1) },
        { descricao: "anotação sem situação", createdAt: t(2) },
        { descricao: "andamento", situacao: "Em andamento", createdAt: t(3) },
        { descricao: "voltou", situacao: "Em aberto", createdAt: t(5) },
        { descricao: "concluída", situacao: "Concluída", createdAt: t(10) },
        { descricao: "reaberta depois de entregue", situacao: "Em aberto", createdAt: t(12) },
      ] } } });
    // OS ainda aberta e OS entregue fora do período não entram
    await prisma.ordemServico.create({ data: { numero: 12, clienteId: cli, situacao: "ABERTA", entrada: t(0), total: 0, historico: { create: [{ descricao: "aberta", situacao: "Em aberto", createdAt: t(0) }] } } });
    await prisma.ordemServico.create({ data: { numero: 13, clienteId: cli, situacao: "CONCLUIDA", entrada: new Date("2026-09-01T12:00:00Z"), saida: new Date("2026-09-02T12:00:00Z"), total: 0, historico: { create: [{ descricao: "aberta", situacao: "Em aberto", createdAt: new Date("2026-09-01T12:00:00Z") }] } } });
    const r = await rel.tempoOs(per);
    // OS 10: aberto 12 h, andamento 36 h. OS 11: aberto 3 h + 5 h, andamento 2 h, e "Concluída" até a reabertura (2 h);
    // o trecho que começa depois da saída não conta
    expect(r.situacoes.map((s) => [s.situacao, s.horas, s.vezes])).toEqual([["Em andamento", 38, 2], ["Em aberto", 20, 3], ["Concluída", 2, 1]]);
    expect(r.situacoes[0].media).toBe(19);
    expect(r.linhas.map((l) => [l.numero, l.cliente, l.tecnico, l.horas, l.atrasada])).toEqual([[10, "Padaria", "Bruno Técnico", 48, true], [11, "Condomínio Azul", "Bruno Técnico", 10, false]]);
    expect(r.tecnicos).toEqual([{ tecnico: "Bruno Técnico", os: 2, horas: 58, atrasadas: 1, media: 29 }]);
    expect(r.resumo).toEqual({ os: 2, mediaHoras: 29, medianaHoras: 29, atrasadas: 1 });
  });

  it("filtra por vendedor e pela loja do contexto", async () => {
    const { v } = await dados();
    expect((await rel.relatorioLucro(per, "documento", { vendedorId: vend })).totais).toMatchObject({ documentos: 1, receita: 630 });
    expect((await rel.curvaAbc(per, "clientes", "valor", { vendedorId: vend })).linhas.map((l) => l.rotulo)).toEqual(["Condomínio Azul"]);
    await prisma.$executeRawUnsafe(`TRUNCATE "Empresa" CASCADE`);
    const a = (await prisma.empresa.create({ data: { razaoSocial: "LOJA A", cnpj: "12345678000195" } })).id;
    const b = (await prisma.empresa.create({ data: { razaoSocial: "LOJA B", cnpj: "98765432000110" } })).id;
    loja.limparCacheLojas();
    await prisma.venda.update({ where: { id: v.id }, data: { empresaId: b } });
    // a OS sem loja aparece em todas; a venda da loja B não aparece na A
    const na = await loja.naLoja(a, () => rel.relatorioLucro(per, "documento"));
    expect(na.linhas.map((l) => l.rotulo)).toEqual(["OS nº 10"]);
    const nb = await loja.naLoja(b, () => rel.relatorioLucro(per, "documento"));
    expect(nb.totais.receita).toBe(1130);
    await prisma.$executeRawUnsafe(`TRUNCATE "Empresa" CASCADE`);
    loja.limparCacheLojas();
  });

  it("painel: período anterior, 12 meses com ano anterior e maiores clientes", async () => {
    await dados();
    // venda de setembro (período anterior) e de outubro do ano passado
    await prisma.venda.create({ data: { numero: 3, clienteId: cli2, vendedorId: vend, situacao: "CONCLUIDA", data: new Date("2026-09-15T15:00:00Z"), total: 100, itens: { create: [{ produtoId: pB, quantidade: 10, valorUnit: 10, custoUnit: 4, subtotal: 100 }] } } });
    await prisma.venda.create({ data: { numero: 4, clienteId: cli, situacao: "CONCLUIDA", data: new Date("2025-10-15T15:00:00Z"), total: 400, itens: { create: [{ produtoId: pB, quantidade: 40, valorUnit: 10, custoUnit: 4, subtotal: 400 }] } } });
    expect(painel.periodoAnterior(per)).toEqual({ de: new Date("2026-09-01T00:00:00Z"), ate: new Date("2026-09-30T00:00:00Z") });
    expect(painel.periodoAnterior({ de: new Date("2026-10-10T00:00:00Z"), ate: new Date("2026-10-19T00:00:00Z") })).toEqual({ de: new Date("2026-09-30T00:00:00Z"), ate: new Date("2026-10-09T00:00:00Z") });
    const d = await painel.painelRelatorios(per, {}, new Date("2026-11-21T00:00:00Z"));
    expect(d.atual).toMatchObject({ receita: 1130, lucro: 640, documentos: 2, vendas: 630, os: 500 });
    expect(d.anterior).toMatchObject({ receita: 100, documentos: 1 });
    expect(painel.variacao(d.atual.receita, d.anterior.receita)).toBeCloseTo(10.3);
    expect(d.mensal).toHaveLength(12);
    expect(d.mensal.at(-1)!.chave).toBe("2026-10");
    expect(d.mensal.at(-1)).toMatchObject({ receita: 1130, anoAnterior: 400 });
    expect(d.mensal.at(-2)).toMatchObject({ chave: "2026-09", receita: 100, anoAnterior: 0 });
    expect(d.clientes.top.map((c) => [c.rotulo, c.receita])).toEqual([["Condomínio Azul", 630], ["Padaria", 500]]);
    expect(d.servicos.top.map((c) => c.rotulo)).toEqual(["Instalação"]);
    expect(d.vendedores.map((x) => x.nome)).toEqual(["Ana Vendas"]);
    expect(painel.variacao(5, 0)).toBeNull();
  });

  it("soma por mês feita no banco (gráfico dos 12 meses) bate com a soma item por item", async () => {
    const { o } = await dados();
    // desconto quebrado, mês virando pelo horário de São Paulo, venda de outro ano e venda cancelada
    await prisma.venda.create({ data: { numero: 5, clienteId: cli, vendedorId: vend, situacao: "CONCLUIDA", data: new Date("2026-09-01T02:30:00Z"), desconto: 33.33, total: 296.67,
      itens: { create: [{ produtoId: pA, quantidade: 1, valorUnit: 300, custoUnit: 151.37, subtotal: 300 }, { produtoId: pB, quantidade: 3, valorUnit: 10.01, custoUnit: 4.444, subtotal: 30.03 }] } } });
    await prisma.venda.create({ data: { numero: 6, clienteId: cli2, situacao: "CONCLUIDA", data: new Date("2025-10-15T15:00:00Z"), total: 400, itens: { create: [{ produtoId: pB, quantidade: 40, valorUnit: 10, custoUnit: 4, subtotal: 400 }] } } });
    await prisma.venda.create({ data: { numero: 7, clienteId: cli2, situacao: "CANCELADA", data: new Date("2026-09-10T15:00:00Z"), total: 50, itens: { create: [{ produtoId: pB, quantidade: 5, valorUnit: 10, custoUnit: 4, subtotal: 50 }] } } });
    const tudo = { de: new Date("2025-01-01T00:00:00Z"), ate: new Date("2026-12-31T00:00:00Z") };
    const pelosItens = async (f = {}) => {
      const m = new Map<string, { receita: number; custo: number }>();
      for (const i of await rel.itensVendidos(tudo, f)) {
        const k = new Date(i.data).toISOString().slice(0, 7);
        const g = m.get(k) ?? { receita: 0, custo: 0 };
        g.receita += i.receita; g.custo += i.custo;
        m.set(k, g);
      }
      return m;
    };
    const confere = async (f = {}) => {
      const esperado = await pelosItens(f), noBanco = await rel.vendidoPorMes(tudo, f);
      expect([...noBanco.keys()].sort()).toEqual([...esperado.keys()].sort());
      for (const [mes, v] of esperado) {
        expect(noBanco.get(mes)!.receita).toBeCloseTo(v.receita, 8);
        expect(noBanco.get(mes)!.custo).toBeCloseTo(v.custo, 8);
      }
      return noBanco;
    };
    const m = await confere();
    // a venda de 01/09 às 02:30 (UTC) ainda é 31/08 em São Paulo
    expect([...m.keys()].sort()).toEqual(["2025-10", "2026-08", "2026-10"]);
    expect(m.get("2026-08")!.receita).toBeCloseTo(296.7, 8); // 330,03 − 33,33
    expect(m.get("2026-10")).toEqual({ receita: 1130, custo: 490 });
    expect((await confere({ vendedorId: vend })).get("2026-10")).toEqual({ receita: 630, custo: 340 });
    // OS com os serviços faturados por outra empresa: as peças contam numa loja e os serviços na outra
    await prisma.$executeRawUnsafe(`TRUNCATE "Empresa" CASCADE`);
    const a = (await prisma.empresa.create({ data: { razaoSocial: "LOJA A", cnpj: "12345678000195" } })).id;
    const b = (await prisma.empresa.create({ data: { razaoSocial: "LOJA B", cnpj: "98765432000110" } })).id;
    loja.limparCacheLojas();
    await prisma.ordemServico.update({ where: { id: o.id }, data: { empresaId: a, empresaServicosId: b, desconto: 17.77 } });
    const na = await loja.naLoja(a, () => confere()), nb = await loja.naLoja(b, () => confere());
    expect(na.get("2026-10")!.receita + nb.get("2026-10")!.receita).toBeCloseTo(630 * 2 + 500 - 17.77, 8); // a venda sem loja aparece nas duas
    await prisma.$executeRawUnsafe(`TRUNCATE "Empresa" CASCADE`);
    loja.limparCacheLojas();
  });

  it("somas por documento e por produto/serviço feitas no banco batem com a soma item por item (período curto e longo)", async () => {
    const { o } = await dados();
    await prisma.venda.create({ data: { numero: 5, clienteId: cli, vendedorId: vend, situacao: "CONCLUIDA", data: new Date("2026-10-02T02:30:00Z"), desconto: 33.33, total: 296.67,
      itens: { create: [{ produtoId: pA, quantidade: 1, valorUnit: 300, custoUnit: 151.37, subtotal: 300 }, { produtoId: pB, quantidade: 3, valorUnit: 10.01, custoUnit: 4.444, subtotal: 30.03 }] } } });
    await prisma.venda.create({ data: { numero: 6, clienteId: cli2, situacao: "CONCLUIDA", data: new Date("2025-10-15T15:00:00Z"), total: 400, itens: { create: [{ produtoId: pB, quantidade: 40, valorUnit: 10, custoUnit: 4, subtotal: 400 }] } } });
    // venda só de serviço, com desconto maior que o valor (receita zero), e venda sem item nenhum (não aparece)
    await prisma.venda.create({ data: { numero: 8, clienteId: cli2, vendedorId: vend, situacao: "CONCLUIDA", data: new Date("2026-10-20T15:00:00Z"), desconto: 250, total: 0, servicos: { create: [{ servicoId: sv, valorUnit: 200, subtotal: 200 }] } } });
    await prisma.venda.create({ data: { numero: 9, clienteId: cli2, situacao: "CONCLUIDA", data: new Date("2026-10-21T15:00:00Z"), total: 0 } });
    const curto = per, longo = { de: new Date("2025-01-01T00:00:00Z"), ate: new Date("2026-12-31T00:00:00Z") };
    const confere = async (p: typeof per, f = {}) => {
      const itens = await rel.itensVendidos(p, f);
      const porDoc = new Map<string, { quantidade: number; receita: number; custo: number; produtos: number }>();
      const porItem = new Map<string, { quantidade: number; receita: number; custo: number; docs: Set<string> }>();
      for (const i of itens) {
        const d = porDoc.get(`${i.origem}:${i.docId}`) ?? { quantidade: 0, receita: 0, custo: 0, produtos: 0 };
        d.quantidade += i.quantidade; d.receita += i.receita; d.custo += i.custo; if (i.tipo === "PRODUTO") d.produtos += i.receita;
        porDoc.set(`${i.origem}:${i.docId}`, d);
        const g = porItem.get(`${i.tipo}:${i.itemId}`) ?? { quantidade: 0, receita: 0, custo: 0, docs: new Set<string>() };
        g.quantidade += i.quantidade; g.receita += i.receita; g.custo += i.custo; g.docs.add(`${i.origem}:${i.docId}`);
        porItem.set(`${i.tipo}:${i.itemId}`, g);
      }
      const docs = await rel.docsVendidos(p, f);
      expect(docs.map((d) => `${d.origem}:${d.docId}`).sort()).toEqual([...porDoc.keys()].sort());
      for (const d of docs) {
        const e = porDoc.get(`${d.origem}:${d.docId}`)!;
        for (const c of ["quantidade", "receita", "custo", "produtos"] as const) expect(d[c]).toBeCloseTo(e[c], 8);
        const i = itens.find((x) => x.origem === d.origem && x.docId === d.docId)!;
        expect([d.numero, d.data, d.clienteId, d.cliente, d.vendedorId, d.vendedor, d.tecnicoId, d.canal, d.osEntrada, d.osPrevisao, d.osSaida])
          .toEqual([i.numero, i.data, i.clienteId, i.cliente, i.vendedorId, i.vendedor, i.tecnicoId, i.canal, i.osEntrada, i.osPrevisao, i.osSaida]);
      }
      // mesma ordem da lista item por item: dia e número
      expect(docs.map((d) => [new Date(d.data).getTime(), d.numero])).toEqual([...docs].sort((a, b) => new Date(a.data).getTime() - new Date(b.data).getTime() || a.numero - b.numero).map((d) => [new Date(d.data).getTime(), d.numero]));
      const somados = await rel.itensSomados(p, f);
      expect(somados.map((s) => `${s.tipo}:${s.itemId}`).sort()).toEqual([...porItem.keys()].sort());
      for (const s of somados) {
        const e = porItem.get(`${s.tipo}:${s.itemId}`)!;
        for (const c of ["quantidade", "receita", "custo"] as const) expect(s[c]).toBeCloseTo(e[c], 8);
        expect(s.documentos).toBe(e.docs.size);
        const i = itens.find((x) => x.tipo === s.tipo && x.itemId === s.itemId)!;
        expect([s.codigo, s.nome]).toEqual([i.codigo, i.nome]);
      }
      return { docs, somados };
    };
    for (const p of [curto, longo]) {
      const { docs } = await confere(p);
      expect(docs.map((d) => d.numero)).not.toContain(9);
      expect(docs.find((d) => d.numero === 8)).toMatchObject({ receita: 0, quantidade: 1 });
      expect(docs.find((d) => d.numero === 5)!.receita).toBeCloseTo(296.7, 8);
      expect((await confere(p, { vendedorId: vend })).docs.map((d) => d.numero)).toEqual([5, 1, 8]);
    }
    // OS com os serviços faturados por outra empresa: as peças contam numa loja e os serviços na outra
    await prisma.$executeRawUnsafe(`TRUNCATE "Empresa" CASCADE`);
    const a = (await prisma.empresa.create({ data: { razaoSocial: "LOJA A", cnpj: "12345678000195" } })).id;
    const b = (await prisma.empresa.create({ data: { razaoSocial: "LOJA B", cnpj: "98765432000110" } })).id;
    loja.limparCacheLojas();
    await prisma.ordemServico.update({ where: { id: o.id }, data: { empresaId: a, empresaServicosId: b, desconto: 17.77 } });
    for (const p of [curto, longo]) {
      const na = await loja.naLoja(a, () => confere(p)), nb = await loja.naLoja(b, () => confere(p));
      const osA = na.docs.find((d) => d.origem === "OS")!, osB = nb.docs.find((d) => d.origem === "OS")!;
      expect(osA.produtos).toBeCloseTo(osA.receita, 8); // na loja das peças, só as peças
      expect(osB.produtos).toBe(0); // na dos serviços, só os serviços
      expect(osA.receita + osB.receita).toBeCloseTo(500 - 17.77, 8);
      expect(na.somados.filter((s) => s.tipo === "SERVICO").map((s) => s.documentos)).toEqual([1]); // só a venda 8 (sem loja); o serviço da OS é da loja B
      expect(nb.somados.find((s) => s.tipo === "SERVICO")!.documentos).toBe(2);
    }
    await prisma.$executeRawUnsafe(`TRUNCATE "Empresa" CASCADE`);
    loja.limparCacheLojas();
  });

  it("evolução do lucro: por dia no mês e por mês em períodos longos", async () => {
    await dados();
    const r = await rel.relatorioLucro(per, "documento");
    expect(r.evolucao.porDia).toBe(true);
    expect(r.evolucao.pontos).toHaveLength(31);
    expect(r.evolucao.pontos.find((p) => p.chave === "2026-10-05")).toMatchObject({ receita: 630, lucro: 290 });
    expect(r.evolucao.pontos.find((p) => p.chave === "2026-10-12")).toMatchObject({ receita: 500, lucro: 350 });
    const ano = await rel.relatorioLucro({ de: new Date("2022-01-01T00:00:00Z"), ate: new Date("2026-11-30T00:00:00Z") }, "cliente");
    expect(ano.evolucao.porDia).toBe(false);
    expect(ano.evolucao.pontos.map((p) => p.chave)).toEqual(["2026-10", "2026-11"]);
    expect(ano.evolucao.pontos[0].receita).toBe(1130);
  });
});
