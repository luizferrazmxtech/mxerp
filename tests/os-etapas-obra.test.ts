import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const { naLoja, limparCacheLojas } = await import("@/lib/empresa/loja");
const { espelharEstrutura } = await import("@/lib/empresa/estrutura");
const est = await import("@/lib/estoque/estoque");
const ord = await import("@/lib/os/ordens");
const { gerarParcelas } = await import("@/lib/orcamentos/orcamentos");
const { equipamentoVazio } = await import("@/lib/os/tipos");
const { valoresEtapa, parteConclusao, reajustarValores } = await import("@/lib/os/faturamento");
const etp = await import("@/lib/os/etapas");
const { agruparContas, desagruparConta } = await import("@/lib/financeiro/agrupar");
type Dados = import("@/lib/os/tipos").DadosOs;

let prod = "", serv = "", cli = "", mx = "", vfx = "";
let u = { id: "", nome: "Caue", papel: "OPERADOR" as const };

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

async function limpar() {
  await prisma.$executeRawUnsafe(`TRUNCATE "Empresa","Orcamento","Anotacao","Lancamento","NotaFiscal","OrdemServico","Reserva","MovimentoEstoque","Saldo","Produto","Servico","Local","Deposito","Pessoa","Sequencia" CASCADE`);
  for (const t of ["CategoriaFinanceira", "FormaPagamento", "ContaBancaria", "CentroCusto", "SituacaoOsConfig", "SituacaoVendaConfig", "SituacaoCompraConfig", "SituacaoOrcamento", "CanalVenda", "ModeloMensagem", "CampoExtra"])
    await prisma.$executeRawUnsafe(`DELETE FROM "${t}" WHERE "empresaId" <> ''`);
  await prisma.$executeRawUnsafe(`DELETE FROM "FormaPagamento" WHERE nome LIKE 'T-%'`);
  limparCacheLojas();
}
afterAll(limpar);

beforeEach(async () => {
  await limpar();
  await prisma.situacaoOsConfig.updateMany({ data: { bloqueados: [] } });
  mx = (await prisma.empresa.create({ data: { razaoSocial: "MXTECH LTDA", nomeFantasia: "MXTECH", cnpj: "12965283000195", createdAt: new Date("2026-01-01") } })).id;
  vfx = (await prisma.empresa.create({ data: { razaoSocial: "VFX INFO SERVICE LTDA", nomeFantasia: "VFX", cnpj: "36130603000155" } })).id;
  limparCacheLojas();
  await prisma.formaPagamento.create({ data: { nome: "T-Boleto", tPag: "15" } });
  await espelharEstrutura(vfx);
  const dep = await prisma.deposito.create({ data: { nome: "Loja", empresaId: mx } });
  const loc = (await prisma.local.create({ data: { depositoId: dep.id, codigo: "A-01" } })).id;
  prod = (await prisma.produto.create({ data: { codigo: "FON", nome: "Fonte ATX", precoVenda: 200, custo: 120, localPadraoId: loc } })).id;
  serv = (await prisma.servico.create({ data: { codigo: "MO", nome: "Mão de obra", preco: 150 } })).id;
  cli = (await prisma.pessoa.create({ data: { nome: "Escritório Central", cliente: true } })).id;
  const usuario = await prisma.usuario.upsert({ where: { email: "os-etapas@local.test" }, update: {}, create: { nome: "Caue", email: "os-etapas@local.test", papel: "OPERADOR" } });
  u = { id: usuario.id, nome: usuario.nome, papel: "OPERADOR" };
  await prisma.$transaction((tx) => est.entrada(tx, { produtoId: prod, localId: loc, quantidade: 5, origemTipo: "IMPLANTACAO" }));
});

const forma = (empresaId: string) => prisma.formaPagamento.findFirstOrThrow({ where: { nome: "T-Boleto", empresaId: empresaId === mx ? "" : empresaId } });

const dados = (m: Partial<Dados> = {}): Dados => ({
  tipo: "SERVICO", numero: "", clienteId: cli, clienteNome: "", data: "2026-11-24", validade: "", vendedorId: "", prazoEntrega: "", aosCuidados: "",
  canal: "Presencial", centroCusto: "Assistência", introducao: "", situacaoId: "so_aberto",
  produtos: [{ produtoId: prod, nome: "Fonte", codigo: "FON", unidade: "UN", detalhes: "", quantidade: "1", tipoValorId: "", valorUnit: "200,00", desconto: "0", descontoPct: false }],
  servicos: [{ servicoId: serv, nome: "Mão de obra", codigo: "MO", detalhes: "", quantidade: "1", valorUnit: "150,00", desconto: "0", descontoPct: false }],
  transportadoraId: "", transportadoraNome: "", frete: "10", mostrarEntrega: false, enderecoEntregaId: "",
  desconto: "35", descontoPct: false, exibirTotal: true,
  gerarCondicoes: true, condicao: "PARCELADO", formaPagamentoId: "", vencimento: "", intervaloDias: "30", numParcelas: "2", primeiraParcela: "2026-12-01",
  parcelas: gerarParcelas(325, 2, "2026-12-01", 30, ""),
  observacoes: "", observacaoInterna: "", camposExtras: {},
  entrada: "2026-11-24T09:30", saida: "", prioridade: "", tecnicoIds: [], outros: "0",
  equipamentos: [{ ...equipamentoVazio(), equipamento: "Computador" }],
  ...m,
});

describe("faturamento da OS por etapas e obra", () => {
  it("divide o desconto entre etapa e conclusão e reajusta parcelas", () => {
    const prods = [{ subtotal: 1000, etapa: null }], servs = [{ subtotal: 8400, etapa: 1 }, { subtotal: 600, etapa: null }];
    // 10.000 em itens, 100 de desconto: a etapa (8.400) leva 84; frete 50
    expect(valoresEtapa({ desconto: 100 }, prods, servs, 1)).toEqual({ totalProdutos: 0, totalServicos: 8400, desconto: 84, total: 8316 });
    expect(parteConclusao({ desconto: 100, total: 9950 }, prods, servs, [{ numero: 1, desconto: 84, total: 8316 }])).toEqual({ totalProdutos: 1000, totalServicos: 600, desconto: 16, total: 1634 });
    expect(reajustarValores([{ valor: 100 }, { valor: 100 }, { valor: 100 }], 100).map((p) => p.valor)).toEqual([33.33, 33.33, 33.34]);
  });

  it("fatura a mão de obra antes (pela VFX), trava os itens e a conclusão cobra só o resto", async () => {
    const formaMx = await forma(mx);
    const mo = (await prisma.servico.create({ data: { codigo: "MOF", nome: "Mão de obra fixa", preco: 8400 } })).id;
    const d = (m: Partial<Dados> = {}) => dados({
      obra: "Residência Morais", desconto: "0", frete: "0", condicao: "AVISTA", formaPagamentoId: formaMx.id, vencimento: "2027-02-10", parcelas: [],
      produtos: [{ produtoId: prod, nome: "Fonte", codigo: "FON", unidade: "UN", detalhes: "", quantidade: "1", tipoValorId: "", valorUnit: "200,00", desconto: "0", descontoPct: false }],
      servicos: [
        { servicoId: mo, nome: "Mão de obra fixa", codigo: "MOF", detalhes: "", quantidade: "1", valorUnit: "8.400,00", desconto: "0", descontoPct: false, etapa: "1" },
        { servicoId: serv, nome: "Mão de obra", codigo: "MO", detalhes: "Automação", quantidade: "1", valorUnit: "150,00", desconto: "0", descontoPct: false },
      ], ...m,
    });
    const o = await naLoja(mx, () => ord.salvarOrdem(d(), u));
    expect(o.obra).toBe("Residência Morais");
    expect((await prisma.osItemServico.findMany({ where: { osId: o.id }, orderBy: { ordem: "asc" } })).map((i) => i.etapa)).toEqual([1, null]);

    // etapa 1: 8.400 em 4x pela VFX, antes da conclusão
    await naLoja(mx, () => etp.faturarEtapa(o.id, { numero: 1, nome: "Mão de obra", empresaServicosId: vfx, formaPagamentoId: formaMx.id, parcelas: 4, primeiroVencimento: "2026-12-15", intervaloDias: 30 }, u));
    const daEtapa = await prisma.lancamento.findMany({ where: { origemTipo: "OS", origemId: o.id }, orderBy: { parcela: "asc" } });
    expect(daEtapa.map((l) => [l.empresaId, Number(l.valor), l.osEtapa])).toEqual([[vfx, 2100, 1], [vfx, 2100, 1], [vfx, 2100, 1], [vfx, 2100, 1]]);
    expect(daEtapa[0].descricao).toBe(`Serviços da OS nº ${o.numero} – etapa 1 (1/4)`);
    await expect(naLoja(mx, () => etp.faturarEtapa(o.id, { numero: 1, parcelas: 1, primeiroVencimento: "2026-12-15" }, u))).rejects.toThrow(/já foi faturada/);
    // o pagamento da OS passa a ser só do resto (peças 200 + automação 150)
    expect((await prisma.osParcela.findMany({ where: { osId: o.id } })).map((p) => Number(p.valor))).toEqual([350]);
    const r = await etp.resumoEtapas(o.id);
    expect(r.faturado).toBe(8400);
    expect(r.conclusao.total).toBe(350);

    // item da etapa faturada não muda; o resto da OS muda à vontade (e o pagamento é do resto)
    await expect(naLoja(mx, () => ord.salvarOrdem(d({ servicos: [{ ...d().servicos[0], valorUnit: "9.000,00" }, d().servicos[1]] }), u, o.id))).rejects.toThrow(/já foram faturados/);
    await naLoja(mx, () => ord.salvarOrdem(d({ servicos: [d().servicos[0], { ...d().servicos[1], valorUnit: "300,00" }] }), u, o.id));
    // conclusão: só peças + automação, pela MXTECH; voltar a OS mantém a etapa
    await naLoja(mx, () => ord.alterarSituacaoOrdem(o.id, "so_concretizada", u));
    const conclusao = await prisma.lancamento.findMany({ where: { origemTipo: "OS", origemId: o.id, osEtapa: null } });
    expect(conclusao.map((l) => [l.empresaId, Number(l.valor)])).toEqual([[mx, 500]]);
    await expect(naLoja(mx, () => etp.faturarEtapa(o.id, { numero: 2, parcelas: 1, primeiroVencimento: "2026-12-15" }, u))).rejects.toThrow();
    await naLoja(mx, () => ord.alterarSituacaoOrdem(o.id, "so_aberto", u));
    expect(await prisma.lancamento.count({ where: { origemTipo: "OS", origemId: o.id, osEtapa: null } })).toBe(0);
    expect(await prisma.lancamento.count({ where: { origemTipo: "OS", origemId: o.id, osEtapa: 1 } })).toBe(4);

    // agrupar e desagrupar contas da etapa mantém a etapa
    const ids = daEtapa.slice(0, 2).map((l) => l.id);
    const g = await naLoja(vfx, () => agruparContas(ids, u));
    await naLoja(vfx, () => desagruparConta(g.titulo.id));
    expect(await prisma.lancamento.count({ where: { origemTipo: "OS", origemId: o.id, osEtapa: 1 } })).toBe(4);

    // desfazer: contas da etapa somem, o pagamento volta ao total e a OS não pode ser juntada enquanto tiver etapa
    await naLoja(mx, () => etp.desfazerEtapa(o.id, 1, u));
    expect(await prisma.lancamento.count({ where: { origemTipo: "OS", origemId: o.id } })).toBe(0);
    expect((await prisma.osParcela.findMany({ where: { osId: o.id } })).map((p) => Number(p.valor))).toEqual([8900]);

    // cancelar a OS desfaz as etapas
    await naLoja(mx, () => etp.faturarEtapa(o.id, { numero: 1, parcelas: 2, primeiroVencimento: "2026-12-15" }, u));
    expect((await prisma.lancamento.findMany({ where: { origemTipo: "OS", origemId: o.id } })).map((l) => [l.empresaId, Number(l.valor)])).toEqual([[mx, 4200], [mx, 4200]]);
    await naLoja(mx, () => ord.alterarSituacaoOrdem(o.id, "so_cancelada", u));
    expect(await prisma.lancamento.count({ where: { origemTipo: "OS", origemId: o.id } })).toBe(0);
    expect(await prisma.osEtapa.count({ where: { osId: o.id } })).toBe(0);
  });
});
