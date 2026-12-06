import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { LOJA_ATUAL } from "@/lib/empresa/loja";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const est = await import("@/lib/estoque/estoque");
const vendas = await import("@/lib/vendas/vendas");
const { garantirPadroes } = await import("@/lib/financeiro/padroes");
const { dadosCupom } = await import("@/lib/pdv/cupom");

let prod: string, dinheiro: string, credito: string;

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "Lancamento","VendaPagamento","VendaItem","Venda","Reserva","MovimentoEstoque","Saldo","Produto","Local","Deposito","Pessoa","Sequencia","FormaPagamento","CategoriaFinanceira","ContaBancaria","NotaFiscal" CASCADE`);
  const dep = await prisma.deposito.create({ data: { nome: "Loja" } });
  const loc = (await prisma.local.create({ data: { depositoId: dep.id, codigo: "A-01" } })).id;
  prod = (await prisma.produto.create({ data: { codigo: "VST01", nome: "Vestido floral", precoVenda: 100, custo: 40, localPadraoId: loc } })).id;
  await prisma.$transaction(async (tx) => {
    await est.entrada(tx, { produtoId: prod, localId: loc, quantidade: 5, origemTipo: "IMPLANTACAO" });
    await garantirPadroes(tx);
  });
  dinheiro = (await prisma.formaPagamento.findUniqueOrThrow({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: "Dinheiro" } } })).id;
  credito = (await prisma.formaPagamento.findUniqueOrThrow({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: "Cartão de crédito" } } })).id;
});

describe("cupom de conferência do PDV", () => {
  it("traz itens, desconto, total, pagamentos e cliente da venda balcão", async () => {
    const cli = await prisma.pessoa.create({ data: { nome: "Maria Souza", cliente: true, documento: "12345678909" } });
    const v = await vendas.vendaBalcao({
      clienteId: cli.id, desconto: 10,
      itens: [{ produtoId: prod, quantidade: 2, valorUnit: 100 }],
      pagamentos: [{ formaPagamentoId: dinheiro, valor: 40 }, { formaPagamentoId: credito, valor: 150, parcelas: 3 }],
    });
    const c = (await dadosCupom(v.id))!;
    expect(c.numero).toBe(v.numero);
    expect(c.cliente).toEqual({ nome: "Maria Souza", documento: "12345678909" });
    expect(c.itens).toEqual([expect.objectContaining({ codigo: "VST01", nome: "Vestido floral", quantidade: 2, valorUnit: 100, total: 200 })]);
    expect(c.subtotal).toBe(200);
    expect(c.desconto).toBe(10);
    expect(c.total).toBe(190);
    expect(c.pagamentos).toEqual([{ forma: "Dinheiro", valor: 40, parcelas: 1 }, { forma: "Cartão de crédito", valor: 150, parcelas: 3 }]);
    expect(c.troco).toBe(0);
    expect(c.nfce).toBeNull();
    expect(c.cancelada).toBe(false);
  });

  it("aponta a NFC-e autorizada e ignora a rejeitada", async () => {
    const v = await vendas.vendaBalcao({ itens: [{ produtoId: prod, quantidade: 1 }], pagamentos: [{ formaPagamentoId: dinheiro, valor: 100 }] });
    await prisma.notaFiscal.create({ data: { modelo: "NFCE", serie: 1, numero: 7, status: "REJEITADA", origemTipo: "VENDA", origemId: v.id, ambiente: "HOMOLOGACAO", valorTotal: 100 } });
    expect((await dadosCupom(v.id))!.nfce).toBeNull();
    await prisma.notaFiscal.create({ data: { modelo: "NFCE", serie: 1, numero: 8, status: "AUTORIZADA", origemTipo: "VENDA", origemId: v.id, ambiente: "HOMOLOGACAO", valorTotal: 100 } });
    expect((await dadosCupom(v.id))!.nfce).toEqual(expect.objectContaining({ numero: 8, status: "AUTORIZADA" }));
    expect((await dadosCupom(v.id))!.cliente).toBeNull();
  });

  it("venda inexistente não tem cupom", async () => {
    expect(await dadosCupom("nao-existe")).toBeNull();
  });
});
