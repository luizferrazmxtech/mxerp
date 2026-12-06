import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const ext = await import("@/lib/financeiro/extrato");
const conc = await import("@/lib/financeiro/conciliacao");
const { garantirPadroes } = await import("@/lib/financeiro/padroes");

const dia = (s: string) => new Date(`${s}T00:00:00Z`);
const vazio = conc.montarHistorico([], []);

describe("favorecido", () => {
  it("tira a operação do banco e fica com o nome", () => {
    expect(conc.favorecido("Pix recebido - Paula Cristina Tome Marleta - Paula Cristina Tome Marleta")).toBe("paula cristina tome marleta");
    expect(conc.favorecido("Boleto de cobrança recebido - PHOENIX-SEG SERVICOS DE MONITORAMENTO")).toBe("phoenix seg servicos de monitoramento");
    expect(conc.favorecido("Pagamento efetuado - PERSONAL CARE OPERADORA DE SAUDE SA")).toBe("personal care operadora de saude sa");
    expect(conc.favorecido("PAGAMENTO BOLETO PASSALACQUA TECH")).toBe("passalacqua tech");
  });
});

describe("análise (sem banco)", () => {
  const t = (id: string, data: string, valor: number, descricao: string) => ({ id, data: dia(data), valor, descricao, conta: "INTER", contaBancariaId: "c1" });
  const a = (id: string, tipo: "PAGAR" | "RECEBER", valor: number, venc: string, descricao: string, pessoa: string | null, extra: Partial<import("@/lib/financeiro/conciliacao").AbertoAnalise> = {}) =>
    ({ id, tipo, valor, vencimento: dia(venc), descricao, pessoa, pessoaId: pessoa ? `p-${pessoa}` : null, categoriaId: "cat1", centroCustoId: null, ...extra });
  const cats = [{ id: "tar", nome: "Tarifas bancárias e taxas de cartão", tipo: "PAGAR" as const }, { id: "rend", nome: "Receitas financeiras", tipo: "RECEBER" as const }];

  it("sugere a conta com nome batendo, com confiança alta, e cada conta para uma linha só", () => {
    const r = conc.analisar(
      [t("t1", "2026-11-10", -229.29, "Pagamento efetuado - SINDICATO DOS EMPREGADOS NO COMERCIO"), t("t2", "2026-11-10", -229.29, "Pagamento efetuado - OUTRA EMPRESA")],
      [a("l1", "PAGAR", 229.29, "2026-11-10", "Contribuição", "Sindicato dos Empregados no Comércio")],
      vazio, cats, dia("2026-11-12"),
    );
    expect(r[0].acao).toBe("BAIXAR");
    expect(r[0].lancamentoId).toBe("l1");
    expect(r[0].nivel).toBe("alta");
    expect(r[1].lancamentoId).toBeNull(); // a conta já foi para a linha certa
  });

  it("não sugere conta de outro cliente só pelo valor (caso FCRJ)", () => {
    const r = conc.analisar(
      [t("t1", "2026-09-15", 3999, "Boleto de cobrança recebido - FCRJ ORGANIZACAO CONTABIL LTDA."), t("t2", "2026-09-15", 1779, "Boleto de cobrança recebido - FCRJ ORGANIZACAO CONTABIL LTDA.")],
      [a("l1", "RECEBER", 4000, "2026-08-10", "Ordem de serviço de nº 6961", "GUSTAVO MORETTI"), a("l2", "RECEBER", 1813.3, "2026-07-14", "Ordem de serviço de nº 6764", "ZPL CONTAINERS")],
      vazio, cats, dia("2026-11-21"),
    );
    for (const x of r) {
      expect(x.acao).toBe("REVISAR");
      expect(x.lancamentoId).toBeNull();
      // continua na lista para escolha manual, com confiança baixa e o aviso
      expect(x.candidatos[0].confianca).toBeLessThanOrEqual(30);
      expect(x.candidatos[0].motivos.join(" ")).toContain("pagador não confere");
    }
  });

  it("mesmo valor e data, mas nome diferente, não vira sugestão; nem conta a pagar", () => {
    const [rec, pag] = conc.analisar(
      [t("t1", "2026-11-10", 99, "Pix recebido - Erika Tejima"), t("t2", "2026-11-10", -100, "Pix enviado - Joao Pereira")],
      [a("l1", "RECEBER", 99, "2026-11-10", "Venda 8258", "Luiz Ferraz ME"), a("l2", "PAGAR", 100, "2026-11-10", "Frete", "TRANSPORTES RAPIDO LTDA")],
      vazio, cats, dia("2026-11-12"),
    );
    expect(rec.acao).toBe("REVISAR");
    expect(pag.acao).toBe("REVISAR");
  });

  it("identifica pelo nosso número do boleto e pelo CNPJ na descrição", () => {
    const [bol, doc] = conc.analisar(
      [{ ...t("t1", "2026-11-10", 150, "Boleto de cobrança recebido - FCRJ ORGANIZACAO CONTABIL"), documento: "00012345" }, t("t2", "2026-11-11", 80, "PIX RECEBIDO 12.345.678/0001-95")],
      [a("l1", "RECEBER", 150, "2026-11-10", "OS 7000", "GUSTAVO MORETTI", { boletos: ["00012345"] }), a("l2", "RECEBER", 80, "2026-11-11", "Venda 1", "ZPL CONTAINERS", { pessoaDocumento: "12345678000195" })],
      vazio, cats, dia("2026-11-12"),
    );
    expect([bol.acao, bol.lancamentoId, bol.nivel]).toEqual(["BAIXAR", "l1", "alta"]);
    expect(bol.motivos[0]).toBe("nosso número do boleto");
    expect([doc.acao, doc.lancamentoId]).toEqual(["BAIXAR", "l2"]);
  });

  it("nome: sobrenome comum e palavras de razão social não bastam", () => {
    expect(conc.nomeConfere("Pix recebido - Gustavo Silva", "GUSTAVO MORETTI")).toBe(false);
    expect(conc.nomeConfere("Boleto - FCRJ ORGANIZACAO CONTABIL LTDA", "ORGANIZACAO CONTABIL ALFA LTDA")).toBe(false);
    expect(conc.nomeConfere("Pix recebido - Tay Motos Ltda", "TAY MOTOS LTDA")).toBe(true);
    expect(conc.nomeConfere("BOLETO PASSALACQUA", "PASSALACQUA TECH LTDA")).toBe(true);
  });

  it("despesa sem histórico: categoria pelo ramo de atividade (CNAE)", () => {
    const cs = [...cats, { id: "terc", nome: "Serviços de terceiros", tipo: "PAGAR" as const }, { id: "comb", nome: "Combustível e veículos", tipo: "PAGAR" as const }];
    const ramos = new Map([["fcrj organizacao contabil ltda", { cnae: "6920601", documento: "11222333000181" }], ["auto posto ipiranga", { cnae: "4731800", documento: null }]]);
    const [cont, posto] = conc.analisar(
      [t("t1", "2026-11-10", -500, "Pagamento efetuado - FCRJ ORGANIZACAO CONTABIL LTDA"), t("t2", "2026-11-10", -200, "Compra no debito - AUTO POSTO IPIRANGA")],
      [], vazio, cs, dia("2026-11-12"), ramos,
    );
    expect([cont.acao, cont.categoriaId]).toEqual(["LANCAR", "terc"]);
    expect(cont.motivos[0]).toContain("contabilidade");
    expect(cont.ramo).toContain("6920-6/01");
    expect([posto.acao, posto.categoriaId]).toEqual(["LANCAR", "comb"]);
  });

  it("aprende com o histórico: pessoa, categoria e centro de custo do favorecido", () => {
    const h = conc.montarHistorico(
      [
        { descricao: "Pix recebido - Erika Tejima - Erika Tejima", lancamentos: [{ pessoaId: "p-Luiz Ferraz ME", categoriaId: "cat1", centroCustoId: "cc-loja", avulso: false }] },
        { descricao: "Pagamento efetuado - GOOGLE CLOUD", lancamentos: [{ pessoaId: null, categoriaId: "sw", centroCustoId: "cc-ti", avulso: true }] },
        { descricao: "Pagamento efetuado - GOOGLE CLOUD", lancamentos: [{ pessoaId: null, categoriaId: "sw", centroCustoId: "cc-ti", avulso: true }] },
      ],
      [],
    );
    const [rec, desp] = conc.analisar(
      [t("t1", "2026-11-10", 99, "Pix recebido - Erika Tejima - Erika Tejima"), t("t2", "2026-11-11", -52.3, "Pagamento efetuado - GOOGLE CLOUD")],
      [a("l1", "RECEBER", 99, "2026-11-08", "Venda 8300", "Luiz Ferraz ME")],
      h, [...cats, { id: "sw", nome: "Software", tipo: "PAGAR" }], dia("2026-11-12"),
    );
    expect(rec.acao).toBe("BAIXAR");
    expect(rec.nivel).toBe("alta");
    expect(rec.centroCustoId).toBe("cc-loja");
    expect(desp.acao).toBe("LANCAR");
    expect(desp.categoriaId).toBe("sw");
    expect(desp.centroCustoId).toBe("cc-ti");
  });

  it("reconhece tarifa e rendimento pela descrição", () => {
    const [tar, rend] = conc.analisar([t("t1", "2026-11-10", -9.9, "TARIFA PACOTE DE SERVICOS"), t("t2", "2026-11-10", 0.14, "Rendimento poupança")], [], vazio, cats, dia("2026-11-12"));
    expect([tar.acao, tar.categoriaId]).toEqual(["LANCAR", "tar"]);
    expect([rend.acao, rend.categoriaId]).toEqual(["LANCAR", "rend"]);
  });

  it("urgência: conta vencida a receber e linha antiga de mês fechado", () => {
    const [venc, velha, nova] = conc.analisar(
      [t("t1", "2026-11-01", 500, "Pix recebido - Tay Motos Ltda"), t("t2", "2026-09-14", -1295.44, "Pagamento efetuado - XYZ"), t("t3", "2026-11-20", -10, "Pagamento efetuado - ABC")],
      [a("l1", "RECEBER", 500, "2026-11-01", "OS 7004", "Tay Motos Ltda")],
      vazio, cats, dia("2026-11-21"),
    );
    expect(venc.urgencia).toBe("urgente");
    expect(venc.prazo).toContain("vencida há 20 dias");
    expect(velha.urgencia).toBe("atencao");
    expect(velha.prazo).toContain("pendente há 68 dias");
    expect(nova.urgencia).toBe("normal");
  });
});

describe("análise com banco", () => {
  let conta: string, catPagar: string, cc: string;
  beforeAll(() => {
    execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
  });
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(`TRUNCATE "Lancamento","TransacaoBancaria","Pessoa","FormaPagamento","CategoriaFinanceira","ContaBancaria","CentroCusto" CASCADE`);
    await prisma.$transaction((tx) => garantirPadroes(tx));
    conta = (await prisma.contaBancaria.create({ data: { nome: "INTER MXTECH" } })).id;
    catPagar = (await prisma.categoriaFinanceira.findFirstOrThrow({ where: { nome: "Outras despesas" } })).id;
    cc = (await prisma.centroCusto.create({ data: { nome: "Administrativo" } })).id;
  });

  it("baixa com centro de custo, aprende e sugere o mesmo centro na próxima vez", async () => {
    const p = await prisma.pessoa.create({ data: { nome: "PERSONAL CARE OPERADORA DE SAUDE SA" } });
    const l1 = await prisma.lancamento.create({ data: { tipo: "PAGAR", descricao: "Plano de saúde 10/2026", valor: 1295.44, vencimento: dia("2026-10-14"), competencia: dia("2026-10-14"), categoriaId: catPagar, pessoaId: p.id } });
    const l2 = await prisma.lancamento.create({ data: { tipo: "PAGAR", descricao: "Plano de saúde 11/2026", valor: 1295.44, vencimento: dia("2026-11-14"), competencia: dia("2026-11-14"), categoriaId: catPagar, pessoaId: p.id } });
    await ext.importarExtrato(conta, [
      { data: dia("2026-10-14"), valor: -1295.44, descricao: "Pagamento efetuado - PERSONAL CARE OPERADORA DE SAUDE SA", chave: "a1" },
      { data: dia("2026-11-14"), valor: -1295.44, descricao: "Pagamento efetuado - PERSONAL CARE OPERADORA DE SAUDE SA", chave: "a2" },
    ], { baixarAutomatico: false });

    let an = await conc.analisarExtrato();
    expect(an.map((x) => x.data)).toEqual(["2026-10-14", "2026-11-14"]); // ordem de lançamento
    expect(an[0].lancamentoId).toBe(l1.id);
    expect(an[1].lancamentoId).toBe(l2.id);
    expect(an[0].centroCustoId).toBeNull();

    await prisma.$transaction((tx) => ext.conciliarTx(tx, an[0].transacaoId, [l1.id], { centroCustoId: cc }));
    expect((await prisma.lancamento.findUniqueOrThrow({ where: { id: l1.id } })).centroCustoId).toBe(cc);

    an = await conc.analisarExtrato();
    expect(an).toHaveLength(1);
    expect(an[0].lancamentoId).toBe(l2.id);
    expect(an[0].centroCustoId).toBe(cc);
    expect(an[0].nivel).toBe("alta");
  });

  it("lançamento avulso grava o centro de custo", async () => {
    await ext.importarExtrato(conta, [{ data: dia("2026-11-10"), valor: -9.9, descricao: "TARIFA PACOTE", chave: "t1" }], { baixarAutomatico: false });
    const [l] = await conc.analisarExtrato();
    expect(l.acao).toBe("LANCAR");
    await prisma.$transaction((tx) => ext.lancarAvulsoTx(tx, l.transacaoId, l.categoriaId!, undefined, cc));
    const lanc = await prisma.lancamento.findFirstOrThrow({ where: { transacaoId: l.transacaoId } });
    expect(lanc.centroCustoId).toBe(cc);
    expect(Number(lanc.valorPago)).toBe(9.9);
  });

  it("busca o ramo pelo CNPJ do cadastro e sugere a categoria da despesa", async () => {
    await prisma.$executeRawUnsafe(`TRUNCATE "FavorecidoExtrato"`);
    await prisma.pessoa.create({ data: { nome: "FCRJ ORGANIZACAO CONTABIL LTDA", documento: "11222333000181" } });
    await ext.importarExtrato(conta, [{ data: dia("2026-11-10"), valor: -500, descricao: "Pagamento efetuado - FCRJ ORGANIZACAO CONTABIL LTDA.", chave: "f1" }], { baixarAutomatico: false });
    const consultados: string[] = [];
    const r = await conc.buscarRamos({ consultar: async (cnpj) => { consultados.push(cnpj); return { cnae: "6920601", razaoSocial: "FCRJ" }; } });
    expect(consultados).toEqual(["11222333000181"]);
    expect(r).toMatchObject({ consultados: 1, achados: 1 });
    const [l] = await conc.analisarExtrato();
    const terc = await prisma.categoriaFinanceira.findFirstOrThrow({ where: { nome: "Serviços de terceiros" } });
    expect([l.acao, l.categoriaId]).toEqual(["LANCAR", terc.id]);
    // segunda vez não consulta de novo
    await conc.buscarRamos({ consultar: async (c) => { consultados.push(c); return { cnae: "", razaoSocial: "" }; } });
    expect(consultados).toHaveLength(1);
  });

  it("conta os conciliados por mês (cartão e filtro de mês) igual à contagem linha a linha", async () => {
    await ext.importarExtrato(conta, [
      { data: dia("2026-09-30"), valor: -10, descricao: "Tarifa A", chave: "m1" },
      { data: dia("2026-10-01"), valor: -20, descricao: "Tarifa B", chave: "m2" },
      { data: dia("2026-10-31"), valor: -30, descricao: "Tarifa C", chave: "m3" },
      { data: dia("2026-11-05"), valor: -40, descricao: "Tarifa D", chave: "m4" },
      { data: dia("2026-11-06"), valor: -50, descricao: "Tarifa E", chave: "m5" },
    ], { baixarAutomatico: false });
    const outra = (await prisma.contaBancaria.create({ data: { nome: "OUTRA CONTA" } })).id;
    await ext.importarExtrato(outra, [{ data: dia("2026-10-15"), valor: -60, descricao: "Tarifa F", chave: "m6" }], { baixarAutomatico: false });
    await prisma.transacaoBancaria.updateMany({ where: { chave: { in: ["m1", "m2", "m6"] } }, data: { situacao: "CONCILIADA" } });
    await prisma.transacaoBancaria.updateMany({ where: { chave: "m3" }, data: { situacao: "IGNORADA" } });
    expect(Object.fromEntries(await conc.conciliadasPorMes())).toEqual({ "2026-09": 1, "2026-10": 3 });
    expect(Object.fromEntries(await conc.conciliadasPorMes(conta))).toEqual({ "2026-09": 1, "2026-10": 2 });
    const total = await prisma.transacaoBancaria.count({ where: { situacao: { in: ["CONCILIADA", "IGNORADA"] } } });
    expect([...(await conc.conciliadasPorMes()).values()].reduce((a, b) => a + b, 0)).toBe(total);
  });

  it("mês inteiro em partes: mesma ordem da lista de uma vez, sem pular nem repetir, mesmo desfazendo no meio", async () => {
    const { conciliadasDoMes, ORDEM_CONCILIADAS } = await import("@/lib/financeiro/conciliados");
    // 23 linhas no mês, várias no mesmo dia, parte sem hora do banco (o desempate cai na ordem de chegada e no id)
    await ext.importarExtrato(conta, Array.from({ length: 23 }, (_, i) => ({ data: dia(`2026-08-${String(1 + (i % 4)).padStart(2, "0")}`), valor: -(10 + i), descricao: `Tarifa P${i}`, chave: `p${i}` })), { baixarAutomatico: false });
    await ext.importarExtrato(conta, [{ data: dia("2026-09-01"), valor: -99, descricao: "Tarifa de outro mês", chave: "p-fora" }], { baixarAutomatico: false });
    await prisma.transacaoBancaria.updateMany({ where: { chave: { startsWith: "p" } }, data: { situacao: "CONCILIADA" } });
    const doMes = await prisma.transacaoBancaria.findMany({ where: { chave: { startsWith: "p" }, descricao: { startsWith: "Tarifa P" } }, select: { id: true, data: true }, orderBy: { id: "asc" } });
    for (const [i, t] of doMes.entries()) if (i % 3) await prisma.transacaoBancaria.update({ where: { id: t.id }, data: { dataHora: new Date(t.data.getTime() + (i % 5) * 3600_000) } });
    const tudo = (await prisma.transacaoBancaria.findMany({ where: { situacao: "CONCILIADA", data: { gte: dia("2026-08-01"), lt: dia("2026-09-01") } }, orderBy: ORDEM_CONCILIADAS, select: { id: true } })).map((t) => t.id);
    expect(tudo).toHaveLength(23);
    const emPartes = async (quantas: number, noMeio?: (recebidas: string[]) => Promise<void>) => {
      const ids: string[] = [];
      for (let volta = 0; volta < 50; volta++) {
        const parte = await conciliadasDoMes({ mes: "2026-08", depois: ids[ids.length - 1], quantas });
        ids.push(...parte.map((t) => t.id));
        if (parte.length < quantas) return ids;
        if (volta === 0) await noMeio?.(ids);
      }
      throw new Error("não terminou");
    };
    for (const quantas of [1, 4, 7, 23, 50]) expect(await emPartes(quantas)).toEqual(tudo);
    // desfaz uma linha já recebida (a última, de onde a próxima parte continua) e outra que ainda não chegou
    const voltou: string[] = [];
    const ids = await emPartes(5, async (recebidas) => {
      voltou.push(recebidas[4], tudo[12]);
      await prisma.transacaoBancaria.updateMany({ where: { id: { in: voltou } }, data: { situacao: "PENDENTE" } });
    });
    expect(ids).toEqual(tudo.filter((id) => id !== tudo[12]));
    // só a conta pedida
    expect(await conciliadasDoMes({ mes: "2026-08", conta: "conta-que-nao-existe", quantas: 50 })).toEqual([]);
  });

  it("busca nos conciliados feita no banco: extrato inteiro, mesma regra da busca da tela, com limite e total", async () => {
    const { buscarConciliadas, buscador, SELECT_CONCILIADA, ORDEM_CONCILIADAS } = await import("@/lib/financeiro/conciliados");
    const joao = await prisma.pessoa.create({ data: { nome: "JOÃO DA CONCEIÇÃO LTDA", fantasia: "Açaí do João", documento: "12.345.678/0001-90" } });
    const maria = await prisma.pessoa.create({ data: { nome: "Maria Antônia", documento: "98765432100" } });
    await ext.importarExtrato(conta, [
      { data: dia("2025-01-10"), valor: -1400, descricao: "PIX ENVIADO - Fornecedor Antigo", chave: "b1" },
      { data: dia("2026-03-02"), valor: 250.5, descricao: "Pix recebido: cliente 123", chave: "b2" },
      { data: dia("2026-03-03"), valor: -80, descricao: "Pagamento de boleto", chave: "b3" },
      { data: dia("2026-03-04"), valor: -80.004, descricao: "TARIFA   MANUTENÇÃO/CONTA", chave: "b4" },
      { data: dia("2026-03-05"), valor: 999, descricao: "Ted recebida", chave: "b5", contraparteDocumento: "55444333000122" },
      { data: dia("2026-03-06"), valor: -15, descricao: "Pendente, não entra", chave: "b6" },
      ...Array.from({ length: 12 }, (_, i) => ({ data: dia(`2024-06-${String(i + 1).padStart(2, "0")}`), valor: -(300 + i), descricao: `Aluguel galpão ${i}`, chave: `ba${i}` })),
    ], { baixarAutomatico: false });
    const outra = (await prisma.contaBancaria.create({ data: { nome: "CONTA DA BUSCA" } })).id;
    await ext.importarExtrato(outra, [{ data: dia("2026-03-07"), valor: -1400, descricao: "Aluguel sala", chave: "b7" }], { baixarAutomatico: false });
    await prisma.transacaoBancaria.updateMany({ where: { chave: { startsWith: "b" }, NOT: { chave: "b6" } }, data: { situacao: "CONCILIADA" } });
    await prisma.transacaoBancaria.updateMany({ where: { chave: "b4" }, data: { situacao: "IGNORADA" } });
    const id = async (chave: string) => (await prisma.transacaoBancaria.findFirstOrThrow({ where: { chave } })).id;
    await prisma.lancamento.create({ data: { tipo: "PAGAR", descricao: "Compra de polpa (NF 55)", valor: 80, vencimento: dia("2026-03-03"), competencia: dia("2026-03-03"), categoriaId: catPagar, pessoaId: joao.id, transacaoId: await id("b3") } });
    await prisma.lancamento.create({ data: { tipo: "RECEBER", descricao: "Venda nº 9001", valor: 250.5, vencimento: dia("2026-03-02"), competencia: dia("2026-03-02"), categoriaId: catPagar, pessoaId: maria.id, transacaoId: await id("b2") } });

    // a regra de referência: a busca da tela (buscador) aplicada em TODAS as conciliadas, na ordem da lista
    const todas = await prisma.transacaoBancaria.findMany({ where: { situacao: { in: ["CONCILIADA", "IGNORADA"] } }, select: SELECT_CONCILIADA, orderBy: ORDEM_CONCILIADAS });
    const naTela = (q: string, filtro: (t: (typeof todas)[number]) => boolean = () => true) => {
      const bate = buscador(q)!;
      return todas.filter(filtro).filter((t) => bate([t.descricao, ...t.lancamentos.flatMap((l) => [l.descricao, l.pessoa?.nome, l.pessoa?.fantasia])], [Number(t.valor)], [t.contraparteDocumento, ...t.lancamentos.map((l) => l.pessoa?.documento)])).map((t) => t.id);
    };
    const buscas = ["joao", "JOÃO DA CONCEIÇÃO", "conceicao ltda", "acai", "antonia", "polpa nf 55", "polpa (nf", "venda n 9001", "1400", "1.400,00", "-1400", "80", "250,50", "55444333000122", "444333", "345.678", "98765", "9876", "manutencao conta", "tarifa manutenção", "galpao", "galpão 1", "aluguel", "pix", "cliente 123", "nada disso existe", "100%", "a_b", "pendente"];
    for (const q of buscas) expect([q, (await buscarConciliadas({ q })).ids]).toEqual([q, naTela(q)]);
    // o que o teste espera ver de fato (não só "igual à tela")
    expect((await buscarConciliadas({ q: "joao" })).ids).toEqual([await id("b3")]); // pelo nome e pela fantasia da pessoa da conta
    expect((await buscarConciliadas({ q: "fornecedor antigo" })).ids).toEqual([await id("b1")]); // linha de 2025, fora das "mais recentes"
    expect((await buscarConciliadas({ q: "pendente" })).ids).toEqual([]);
    expect((await buscarConciliadas({ q: "1400" })).ids).toEqual([await id("b7"), await id("b1")]);
    // conta e mês escolhidos
    expect((await buscarConciliadas({ q: "1400", conta })).ids).toEqual([await id("b1")]);
    expect((await buscarConciliadas({ q: "aluguel", conta: outra })).ids).toEqual([await id("b7")]);
    expect((await buscarConciliadas({ q: "aluguel", mes: "2024-06" })).ids).toEqual(naTela("aluguel", (t) => t.data.toISOString().startsWith("2024-06")));
    // limite: vêm as mais recentes e o total achado no extrato inteiro
    const cortada = await buscarConciliadas({ q: "aluguel", limite: 5 });
    expect(cortada.total).toBe(13);
    expect(cortada.ids).toEqual(naTela("aluguel").slice(0, 5));
    expect(await buscarConciliadas({ q: "   " })).toEqual({ ids: [], total: 0 });
  });

  it("a busca de ramos da tela não repete a cada abertura: só com linha nova, fila cheia ou depois de 10 minutos", async () => {
    await prisma.$executeRawUnsafe(`TRUNCATE "FavorecidoExtrato"`);
    await prisma.pessoa.create({ data: { nome: "FCRJ ORGANIZACAO CONTABIL LTDA", documento: "11222333000181" } });
    await prisma.pessoa.create({ data: { nome: "POSTO BOA VIAGEM LTDA", documento: "44555666000199" } });
    await ext.importarExtrato(conta, [{ data: dia("2026-11-10"), valor: -500, descricao: "Pagamento efetuado - FCRJ ORGANIZACAO CONTABIL LTDA.", chave: "t1" }], { baixarAutomatico: false });
    const consultados: string[] = [];
    const consultar = async (cnpj: string) => { consultados.push(cnpj); return { cnae: "6920601", razaoSocial: "X" }; };
    expect(await conc.buscarRamosDaTela({ consultar })).toMatchObject({ consultados: 1 });
    expect(await conc.buscarRamosDaTela({ consultar })).toBeNull();
    // chegou linha nova no extrato: roda de novo na hora
    await ext.importarExtrato(conta, [{ data: dia("2026-11-11"), valor: -80, descricao: "Pagamento efetuado - POSTO BOA VIAGEM LTDA", chave: "t2" }], { baixarAutomatico: false });
    expect(await conc.buscarRamosDaTela({ consultar })).toMatchObject({ consultados: 1 });
    expect(consultados).toEqual(["11222333000181", "44555666000199"]);
    expect(await conc.buscarRamosDaTela({ consultar })).toBeNull();
  });

  it("guarda hora e CPF/CNPJ do banco, completa linhas antigas e usa o CNPJ para identificar e achar o ramo", async () => {
    await prisma.$executeRawUnsafe(`TRUNCATE "FavorecidoExtrato"`);
    const linha = { data: dia("2026-11-10"), valor: -500, descricao: "Pagamento efetuado - FCRJ ORGANIZACAO CONTABIL LTDA.", chave: "h1" };
    await ext.importarExtrato(conta, [linha], { baixarAutomatico: false });
    // a mesma linha chega de novo, agora com hora e CNPJ: completa sem duplicar
    await ext.importarExtrato(conta, [{ ...linha, dataHora: new Date("2026-11-10T13:25:00Z"), contraparteDocumento: "11222333000181" }], { baixarAutomatico: false });
    const t = await prisma.transacaoBancaria.findFirstOrThrow({ where: { chave: "h1" } });
    expect(t.contraparteDocumento).toBe("11222333000181");
    const consultados: string[] = [];
    await conc.buscarRamos({ consultar: async (c) => { consultados.push(c); return { cnae: "6920601", razaoSocial: "FCRJ" }; } });
    expect(consultados).toEqual(["11222333000181"]);
    const [l] = await conc.analisarExtrato();
    expect(l.hora).toBe("10:25");
    expect(l.documentoFavorecido).toBe("11222333000181");
    expect(l.acao).toBe("LANCAR");
  });
});

describe("dados do banco", async () => {
  const inter = await import("@/lib/financeiro/inter");
  it("lê a hora e o CPF/CNPJ da contraparte do Inter e a hora do OFX", () => {
    expect(inter.dataHoraInter({ dataInclusao: "2026-11-05 10:23:11" })?.toISOString()).toBe("2026-11-05T13:23:11.000Z");
    expect(inter.dataHoraInter({ dataTransacao: "2026-11-05" })).toBeNull();
    expect(inter.documentoContraparte({ cpfCnpjPagador: "123.456.789-09", cpfCnpjRecebedor: "11.222.333/0001-81" }, true)).toBe("11222333000181");
    expect(inter.documentoContraparte({ cpfCnpjPagador: "123.456.789-09", cpfCnpjRecebedor: "11.222.333/0001-81" }, false)).toBe("12345678909");
    expect(inter.documentoContraparte({ nomeRecebedor: "X" }, true)).toBeNull();
    expect(ext.dataHoraOfx("20261105103000[-3:BRT]")?.toISOString()).toBe("2026-11-05T13:30:00.000Z");
    expect(ext.dataHoraOfx("20261105000000[-3:BRT]")).toBeNull();
  });

  it("CPF/CNPJ mandado pelo banco identifica o cliente mesmo com nome diferente", () => {
    const [r] = conc.analisar(
      [{ id: "t1", data: dia("2026-11-10"), valor: 300, descricao: "Pix recebido - J S", conta: "INTER", contaBancariaId: "c", contraparteDocumento: "12345678909" }],
      [{ id: "l1", tipo: "RECEBER", valor: 300, vencimento: dia("2026-11-10"), descricao: "OS 1", pessoa: "JOAO DA SILVA", pessoaId: "p1", categoriaId: "c1", centroCustoId: null, pessoaDocumento: "12345678909" }],
      vazio, [], dia("2026-11-12"),
    );
    expect([r.acao, r.lancamentoId, r.motivos[0]]).toEqual(["BAIXAR", "l1", "CPF/CNPJ confere"]);
  });
});

describe("pagamento a funcionários", () => {
  const cats = { SALARIO: "sal", ADIANTAMENTO: "adi", FERIAS: "fer", DECIMO: "dec", OUTROS: "out" } as const;
  const func = (salarioRef: number | null = null) => ({ id: "u1", nome: "Marcos Antonio da Silva Souza", cpf: "52998224725", salarioRef });

  it("nome completo da pessoa: todas as palavras do extrato no cadastro", () => {
    expect(conc.nomePessoaConfere("Pix enviado - Marcos Silva", "Marcos Antonio da Silva Souza")).toBe(true);
    expect(conc.nomePessoaConfere("Pix enviado - Marcos Pereira", "Marcos Antonio da Silva Souza")).toBe(false);
    expect(conc.nomePessoaConfere("Pix enviado - Marcos", "Marcos Antonio da Silva Souza")).toBe(false);
  });

  it("classifica pela data e pela descrição, com a competência certa", () => {
    const c = (data: string, valor: number, desc = "Pix enviado - Marcos Silva", ref: number | null = 2000) => conc.classificarPagamento(dia(data), -valor, desc, ref);
    expect(c("2026-11-05", 2000)).toMatchObject({ tipo: "SALARIO" });
    expect(c("2026-11-05", 2000).competencia.toISOString().slice(0, 10)).toBe("2026-10-01");
    expect(c("2026-11-30", 2000).competencia.toISOString().slice(0, 10)).toBe("2026-11-01");
    expect(c("2026-11-20", 800)).toMatchObject({ tipo: "ADIANTAMENTO" });
    expect(c("2026-11-20", 800, undefined, null)).toMatchObject({ tipo: "ADIANTAMENTO" });
    expect(c("2026-11-18", 2700)).toMatchObject({ tipo: "FERIAS" });
    expect(c("2026-11-18", 1800)).toMatchObject({ tipo: "OUTROS" });
    expect(c("2026-11-05", 2700, "Pix enviado - Marcos Silva - ferias")).toMatchObject({ tipo: "FERIAS" });
    expect(c("2026-11-28", 1000, "Pix enviado - 13o salario Marcos Silva")).toMatchObject({ tipo: "DECIMO" });
  });

  it("linha de funcionário vira lançamento na subcategoria, mesmo com histórico de outra categoria", () => {
    const t = (id: string, data: string, valor: number, descricao: string, extra = {}) => ({ id, data: dia(data), valor, descricao, conta: "INTER", contaBancariaId: "c", ...extra });
    const h = conc.montarHistorico([{ descricao: "Pix enviado - Marcos Silva", lancamentos: [{ pessoaId: null, categoriaId: "outra", centroCustoId: null, avulso: true }] }], []);
    const [sal, adi, outro] = conc.analisar(
      [t("t1", "2026-11-05", -2000, "Pix enviado - Marcos Silva"), t("t2", "2026-11-20", -700, "Pix enviado - M S", { contraparteDocumento: "52998224725" }), t("t3", "2026-11-05", -50, "Pix enviado - Joao Pereira")],
      [], h, [], dia("2026-11-21"), new Map(), { funcionarios: [func(2000)], categorias: { ...cats } },
    );
    expect([sal.acao, sal.categoriaId, sal.tipoPessoal, sal.competencia]).toEqual(["LANCAR", "sal", "Salário", "2026-10-01"]);
    expect(sal.descricaoLancamento).toBe("Salário 10/2026 - MARCOS ANTONIO DA SILVA SOUZA");
    expect(sal.motivos[0]).toContain("nome confere");
    expect([adi.categoriaId, adi.confianca]).toEqual(["adi", 95]); // CPF mandado pelo banco
    expect(outro.funcionario).toBeNull();
  });

  it("no banco: cria as subcategorias, sugere e lança com a competência do mês anterior", async () => {
    await prisma.$executeRawUnsafe(`TRUNCATE "Lancamento","TransacaoBancaria","CategoriaFinanceira","ContaBancaria","FavorecidoExtrato" CASCADE`);
    await prisma.$transaction((tx) => garantirPadroes(tx));
    const conta = (await prisma.contaBancaria.create({ data: { nome: "INTER" } })).id;
    await prisma.usuario.upsert({ where: { email: "marcos@func.test" }, create: { nome: "Marcos Antonio da Silva Souza", email: "marcos@func.test", cpf: "529.982.247-25" }, update: { ativo: true } });
    await ext.importarExtrato(conta, [{ data: dia("2026-11-06"), valor: -2100, descricao: "Pix enviado - Marcos Silva", chave: "s1", contraparteDocumento: "52998224725" }], { baixarAutomatico: false });
    const [l] = await conc.analisarExtrato();
    const sal = await prisma.categoriaFinanceira.findFirstOrThrow({ where: { nome: "Salários", tipo: "PAGAR" }, include: { pai: true } });
    expect(sal.pai?.nome).toBe("Salários e encargos");
    expect([l.acao, l.categoriaId, l.competencia]).toEqual(["LANCAR", sal.id, "2026-10-01"]);
    await prisma.$transaction((tx) => ext.lancarAvulsoTx(tx, l.transacaoId, l.categoriaId!, l.descricaoLancamento!, null, new Date(`${l.competencia}T00:00:00Z`)));
    const lanc = await prisma.lancamento.findFirstOrThrow({ where: { transacaoId: l.transacaoId } });
    expect(lanc.descricao).toBe("Salário 10/2026 - MARCOS ANTONIO DA SILVA SOUZA");
    expect(lanc.competencia.toISOString().slice(0, 10)).toBe("2026-10-01");
    expect(lanc.pagoEm?.toISOString().slice(0, 10)).toBe("2026-11-06");
    // o próximo pagamento do mesmo funcionário usa esse salário como referência (dia 18, 2.800 = férias)
    await ext.importarExtrato(conta, [{ data: dia("2026-11-18"), valor: -2800, descricao: "Pix enviado - Marcos Silva", chave: "s2" }], { baixarAutomatico: false });
    const [f] = await conc.analisarExtrato();
    expect(f.tipoPessoal).toBe("Férias");
    await prisma.usuario.update({ where: { email: "marcos@func.test" }, data: { ativo: false } });
  });
});
