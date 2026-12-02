import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const cmp = await import("@/lib/compras/compras");
const cart = await import("@/lib/compras/carteira");
const { fluxoCaixa } = await import("@/lib/financeiro/fluxo");
const { gerarRecebimentos } = await import("@/lib/financeiro/lancamentos");
const { categoria, garantirPadroes } = await import("@/lib/financeiro/padroes");
const { gerarParcelas } = await import("@/lib/orcamentos/tipos");
type Dados = import("@/lib/compras/tipos").DadosCompra;

let prod = "", forn = "", outro = "", loc = "";
let u = { id: "", nome: "Luiz", papel: "ADMIN" as const };

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "Compra","CarteiraFechamento","Lancamento","Reserva","MovimentoEstoque","Saldo","ItemFornecedor","Produto","Local","Deposito","Sequencia" CASCADE`);
  await prisma.formaPagamento.deleteMany({ where: { OR: [{ nome: { startsWith: "Maquininha" } }, { nome: { startsWith: "Crédito" } }] } });
  await prisma.contaBancaria.deleteMany({ where: { fornecedorId: { not: null } } });
  await prisma.$executeRawUnsafe(`TRUNCATE "Pessoa" CASCADE`);
  await prisma.situacaoCompraConfig.updateMany({ data: { bloqueados: [], permiteEdicao: true } });
  const dep = await prisma.deposito.create({ data: { nome: "Loja" } });
  loc = (await prisma.local.create({ data: { depositoId: dep.id, codigo: "A-01" } })).id;
  prod = (await prisma.produto.create({ data: { codigo: "CAM", nome: "Câmera", precoVenda: 300, custo: 100, localPadraoId: loc } })).id;
  forn = (await prisma.pessoa.create({ data: { nome: "PASSALACQUA TECH LTDA", fantasia: "Passalacqua", fornecedor: true } })).id;
  outro = (await prisma.pessoa.create({ data: { nome: "Route 66 Distribuidora", fantasia: "Route 66", fornecedor: true } })).id;
  const usuario = await prisma.usuario.upsert({ where: { email: "carteira@local.test" }, update: {}, create: { nome: "Luiz", email: "carteira@local.test", papel: "ADMIN" } });
  u = { id: usuario.id, nome: usuario.nome, papel: "ADMIN" };
});

const dados = (m: Partial<Dados> & { total?: number } = {}): Dados => {
  const total = m.total ?? 1000;
  return {
    tipo: "PRODUTO", numero: "", fornecedorId: forn, fornecedorNome: "", data: "2026-11-10", situacaoId: "sc_confirmada", numeroNfe: "", chaveNfe: "", centroCusto: "",
    produtos: [{ produtoId: prod, nome: "Câmera", codigo: "CAM", unidade: "UN", detalhes: "", quantidade: "1", valorUnit: total.toFixed(2).replace(".", ","), desconto: "", descontoPct: false }],
    servicos: [], transportadoraId: "", transportadoraNome: "", frete: "", freteNoTotal: true, impostos: "", impostosNoTotal: true,
    desconto: "", descontoPct: false, condicao: "PARCELADO", formaPagamentoId: "", vencimento: "", intervaloDias: "30", numParcelas: "2", primeiraParcela: "2026-12-24",
    parcelas: gerarParcelas(total, 2, "2026-12-24", 30, ""), observacoes: "", observacaoInterna: "", camposExtras: {}, ...m,
  };
};
const pagar = (id: string) => prisma.lancamento.findMany({ where: { origemTipo: "COMPRA", origemId: id }, orderBy: { parcela: "asc" } });
const dia = (s: string) => new Date(`${s}T00:00:00Z`);

describe("carteira de fornecedores", () => {
  it("compra com a forma Carteira não gera conta a pagar, soma no saldo do fornecedor e o acordo junta e parcela", async () => {
    await prisma.$transaction((tx) => garantirPadroes(tx));
    const carteira = await prisma.formaPagamento.findFirstOrThrow({ where: { nome: "Carteira do fornecedor" } });
    expect(carteira.carteiraFornecedor).toBe(true);
    const naCarteira = (m: Partial<Dados> & { total?: number }) => dados({ condicao: "AVISTA", formaPagamentoId: carteira.id, parcelas: [], ...m });
    const a = await cmp.salvarCompra(naCarteira({ total: 1000 }), u);
    const b = await cmp.salvarCompra(naCarteira({ total: 500, data: "2026-11-28" }), u);
    const c = await cmp.salvarCompra(naCarteira({ total: 300, data: "2026-12-01" }), u);
    const normal = await cmp.salvarCompra(dados({ total: 200 }), u); // boleto normal: contas a pagar
    expect(await pagar(a.id)).toHaveLength(0);
    expect(await pagar(normal.id)).toHaveLength(2);

    expect((await cart.carteiraEmAberto()).map((g) => [g.fornecedor, g.total, g.compras.length])).toEqual([["Passalacqua", 1800, 3]]);
    // fluxo: a carteira não tem data, vem à parte
    const f = await fluxoCaixa({ de: dia("2026-12-01"), ate: dia("2027-01-31"), hoje: dia("2026-12-02") });
    expect(f.emCarteira).toBe(1800);
    expect(f.aPagar).toBe(200);

    // acordo: junta só a e b em 3x
    const r = await cart.parcelarCarteira({ fornecedorId: forn, compraIds: [a.id, b.id], parcelas: 3, primeiroVencimento: dia("2026-12-15") }, u);
    expect(r).toMatchObject({ total: 1500, quantidade: 2 });
    const parcelas = await prisma.lancamento.findMany({ where: { origemTipo: "CARTEIRA" }, orderBy: { parcela: "asc" } });
    expect(parcelas.map((l) => [l.descricao, l.vencimento.toISOString().slice(0, 10), Number(l.valor)])).toEqual([
      ["Carteira Passalacqua (1/3)", "2026-12-15", 500], ["Carteira Passalacqua (2/3)", "2027-01-15", 500], ["Carteira Passalacqua (3/3)", "2027-02-15", 500],
    ]);
    expect((await cart.carteiraEmAberto())[0]).toMatchObject({ total: 300 });
    // compra já parcelada não deixa cancelar
    await expect(cmp.alterarSituacaoCompra(a.id, "sc_cancelada", u)).rejects.toThrow(/parcelamento da carteira/);
    // compra ainda em carteira cancela e sai da carteira
    await cmp.alterarSituacaoCompra(c.id, "sc_cancelada", u);
    expect(await cart.carteiraEmAberto()).toEqual([]);

    await cart.desfazerFechamento(r.fechamento.id);
    expect(await prisma.lancamento.count({ where: { origemTipo: "CARTEIRA" } })).toBe(0);
    expect((await cart.carteiraEmAberto())[0]).toMatchObject({ total: 1500 });
    await cmp.alterarSituacaoCompra(a.id, "sc_cancelada", u);
    expect((await prisma.compra.findUniqueOrThrow({ where: { id: a.id } })).carteiraValor).toBeNull();
    await expect(cart.parcelarCarteira({ fornecedorId: forn, compraIds: [a.id, b.id], parcelas: 2, primeiroVencimento: dia("2026-12-15") }, u)).rejects.toThrow(/não está mais na carteira/);
  });

  it("passa para a carteira as compras do período que já tinham contas a pagar soltas", async () => {
    const a = await cmp.salvarCompra(dados({ total: 800 }), u);
    const pago = await cmp.salvarCompra(dados({ total: 200 }), u);
    const fora = await cmp.salvarCompra(dados({ total: 100, data: "2026-10-31" }), u);
    expect(await pagar(a.id)).toHaveLength(2);
    const caixa = await prisma.contaBancaria.findFirstOrThrow({ where: { nome: "Caixa" } });
    await prisma.lancamento.updateMany({ where: { origemId: pago.id, parcela: 1 }, data: { pagoEm: dia("2026-11-20"), valorPago: 100, contaBancariaId: caixa.id } });

    const r = await cart.passarParaCarteira(forn, dia("2026-11-01"), dia("2026-11-30"));
    expect(r).toMatchObject({ passadas: 1, valor: 800 });
    expect(r.puladas).toHaveLength(1);
    expect(await pagar(a.id)).toHaveLength(0);
    expect(await pagar(fora.id)).toHaveLength(2);
    expect((await cart.carteiraEmAberto())[0]).toMatchObject({ total: 800 });
  });
});

describe("maquininha do fornecedor (crédito com a Route 66)", () => {
  it("recebimento cai no crédito sem a taxa, compra com a forma Crédito abate o saldo e o crédito fica fora do fluxo", async () => {
    await prisma.$transaction((tx) => garantirPadroes(tx));
    const r = await cart.criarCreditoFornecedor(outro);
    expect(r.criadas).toEqual(["Maquininha Route 66 crédito", "Maquininha Route 66 débito", "Crédito Route 66"]);
    const conta = await prisma.contaBancaria.findFirstOrThrow({ where: { fornecedorId: outro } });
    const credito = await prisma.formaPagamento.findFirstOrThrow({ where: { nome: "Maquininha Route 66 crédito" } });
    const debito = await prisma.formaPagamento.findFirstOrThrow({ where: { nome: "Maquininha Route 66 débito" } });
    const abate = await prisma.formaPagamento.findFirstOrThrow({ where: { nome: "Crédito Route 66" } });

    const catId = (await prisma.$transaction((tx) => categoria(tx, "Venda de produtos", "RECEBER"))).id;
    await prisma.$transaction((tx) => gerarRecebimentos(tx, {
      origemTipo: "VENDA", origemId: "v1", descricao: "Venda nº 1", categoriaId: catId, data: dia("2026-12-01"),
      pagamentos: [
        { formaPagamentoId: credito.id, valor: 1000, parcelas: 1, bandeira: "Visa" }, // 2,11% → 978,90
        { formaPagamentoId: credito.id, valor: 1000, parcelas: 10, bandeira: "Elo" }, // 7-12x Elo 3,10% → 969,00
        { formaPagamentoId: debito.id, valor: 100, bandeira: "Mastercard" }, // 1,20% → 98,80
      ],
    }));
    expect(await cart.saldoDaConta(prisma, conta.id)).toBe(2046.7);

    // compra paga metade com o crédito e metade a prazo: o crédito sai na hora
    const c = await cmp.salvarCompra(dados({ fornecedorId: outro, total: 1000, parcelas: [
      { vencimento: "2026-12-01", valor: "500,00", formaPagamentoId: abate.id, observacao: "" },
      { vencimento: "2026-12-30", valor: "500,00", formaPagamentoId: "", observacao: "" },
    ] }), u);
    const ls = await pagar(c.id);
    expect(ls.map((l) => [Number(l.valor), !!l.pagoEm, l.contaBancariaId === conta.id])).toEqual([[500, true, true], [500, false, false]]);
    expect(await cart.saldoDaConta(prisma, conta.id)).toBe(1546.7);

    // crédito não cobre: recusa
    await expect(cmp.salvarCompra(dados({ fornecedorId: outro, total: 2000, condicao: "AVISTA", formaPagamentoId: abate.id, parcelas: [] }), u)).rejects.toThrow(/não cobre/);
    // crédito da Route 66 não paga compra de outro fornecedor
    await expect(cmp.salvarCompra(dados({ total: 100, condicao: "AVISTA", formaPagamentoId: abate.id, parcelas: [] }), u)).rejects.toThrow(/outro fornecedor/);

    // fluxo de todas as contas não vê o crédito; filtrando a conta, vê
    const todas = await fluxoCaixa({ de: dia("2026-12-01"), ate: dia("2026-12-31"), hoje: dia("2026-12-02") });
    expect(todas.recebido).toBe(0);
    expect(todas.pago).toBe(0);
    expect(todas.aPagar).toBe(500);
    const so = await fluxoCaixa({ de: dia("2026-12-01"), ate: dia("2026-12-31"), hoje: dia("2026-12-02"), contaId: conta.id });
    expect(so.saldo).toBe(1546.7);

    // cancelar a compra devolve o crédito
    await cmp.alterarSituacaoCompra(c.id, "sc_cancelada", u);
    expect(await cart.saldoDaConta(prisma, conta.id)).toBe(2046.7);
  });
});
