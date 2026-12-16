import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { LOJA_ATUAL } from "@/lib/empresa/loja";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const est = await import("@/lib/estoque/estoque");
const vendas = await import("@/lib/vendas/vendas");
const ped = await import("@/lib/vendas/pedidos");
const prodLib = await import("@/lib/itens/produtos");
const { naLoja, limparCacheLojas } = await import("@/lib/empresa/loja");
const { garantirPadroes } = await import("@/lib/financeiro/padroes");
const { baixarLancamento, estornarLancamento } = await import("@/lib/financeiro/lancamentos");
const { trocarFormaDaConta } = await import("@/lib/financeiro/taxas");
const { fluxoCaixa } = await import("@/lib/financeiro/fluxo");
const { situacaoConta } = await import("@/lib/financeiro/lista");
const vis = await import("@/lib/veiculos/vistorias");
const neg = await import("@/lib/veiculos/negociacoes");
const { parcelasDaProposta, trocaDaVistoria, FORMA_FINANCIAMENTO } = await import("@/lib/veiculos/troca");
const { ITENS_VISTORIA } = await import("@/lib/veiculos/negocio");
const { VEICULO_VAZIO } = await import("@/lib/veiculos/tipos");
type Dados = import("@/lib/orcamentos/tipos").DadosOrcamento;
type DadosProduto = import("@/lib/itens/tipos").DadosProduto;

let prod = "", cli = "", permuta = "", pix = "", caixa = "", loc = "";
let u = { id: "", nome: "Luiz", papel: "ADMIN" as const };

beforeAll(() => execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" }));

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "NegociacaoPagamento","Negociacao","Vistoria","Financeira","Veiculo","Lancamento","VendaPagamento","VendaItem","Venda","HistoricoValor","ProdutoValor","Reserva","MovimentoEstoque","Saldo","Produto","Servico","TipoValor","Local","Deposito","Pessoa","Sequencia","FormaPagamento","CategoriaFinanceira","ContaBancaria","Empresa" CASCADE`);
  limparCacheLojas();
  await prisma.situacaoVendaConfig.updateMany({ data: { bloqueados: [], permiteEdicao: true } });
  const dep = await prisma.deposito.create({ data: { nome: "Loja" } });
  loc = (await prisma.local.create({ data: { depositoId: dep.id, codigo: "A-01" } })).id;
  prod = (await prisma.produto.create({ data: { codigo: "NB", nome: "Nobreak", precoVenda: 1000, custo: 600, localPadraoId: loc } })).id;
  cli = (await prisma.pessoa.create({ data: { nome: "Cliente da Troca", cliente: true } })).id;
  const usuario = await prisma.usuario.upsert({ where: { email: "troca@local.test" }, update: {}, create: { nome: "Luiz", email: "troca@local.test", papel: "ADMIN" } });
  u = { id: usuario.id, nome: usuario.nome, papel: "ADMIN" };
  await prisma.$transaction(async (tx) => {
    await est.entrada(tx, { produtoId: prod, localId: loc, quantidade: 10, origemTipo: "IMPLANTACAO" });
    await garantirPadroes(tx);
  });
  permuta = (await prisma.formaPagamento.findUniqueOrThrow({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: "Troca / Permuta" } } })).id;
  pix = (await prisma.formaPagamento.findUniqueOrThrow({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: "PIX" } } })).id;
  caixa = (await prisma.contaBancaria.findUniqueOrThrow({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: "Caixa" } } })).id;
});

const pedido = (m: Partial<Dados> = {}): Dados => ({
  tipo: "PRODUTO", numero: "", clienteId: cli, clienteNome: "", data: "2026-12-16", validade: "", vendedorId: "", prazoEntrega: "", aosCuidados: "",
  canal: "Presencial", centroCusto: "", introducao: "", situacaoId: "sv_concretizada",
  produtos: [{ produtoId: prod, nome: "Nobreak", codigo: "NB", unidade: "UN", detalhes: "", quantidade: "1", tipoValorId: "", valorUnit: "1000,00", desconto: "0", descontoPct: false }],
  servicos: [], transportadoraId: "", transportadoraNome: "", frete: "0", mostrarEntrega: false, enderecoEntregaId: "", desconto: "", descontoPct: false, exibirTotal: true,
  gerarCondicoes: true, condicao: "PARCELADO", formaPagamentoId: "", vencimento: "2026-12-16", intervaloDias: "30", numParcelas: "2", primeiraParcela: "2026-12-16",
  parcelas: [
    { vencimento: "2026-12-16", valor: "400,00", formaPagamentoId: permuta, observacao: "Notebook usado", bandeira: "", vezes: "" },
    { vencimento: "2026-12-20", valor: "600,00", formaPagamentoId: pix, observacao: "", bandeira: "", vezes: "" },
  ],
  observacoes: "", observacaoInterna: "", camposExtras: {}, ...m,
});

const contasDaVenda = async (vendaId: string) => {
  const rec = await prisma.lancamento.findMany({ where: { origemTipo: "VENDA", origemId: vendaId }, orderBy: { parcela: "asc" }, include: { permutas: { include: { categoria: true } } } });
  return { rec, pagar: rec.flatMap((r) => r.permutas) };
};

describe("forma de pagamento troca / permuta", () => {
  it("a parcela em troca gera a conta a pagar do bem ao cliente e as duas nascem compensadas, sem caixa nem banco", async () => {
    const v = await ped.salvarPedido(pedido(), u);
    const { rec, pagar } = await contasDaVenda(v.id);
    expect(rec).toHaveLength(2);
    expect(rec[0]).toMatchObject({ tipo: "RECEBER", compensado: true, contaBancariaId: null, formaPagamentoId: permuta, pessoaId: cli });
    expect([Number(rec[0].valor), Number(rec[0].valorPago)]).toEqual([400, 400]);
    expect(rec[0].pagoEm).not.toBeNull();
    // o PIX continua uma conta a receber normal, em aberto
    expect(rec[1]).toMatchObject({ compensado: false, pagoEm: null, formaPagamentoId: pix });
    expect(pagar).toHaveLength(1);
    expect(pagar[0]).toMatchObject({ tipo: "PAGAR", compensado: true, contaBancariaId: null, pessoaId: cli, permutaDeId: rec[0].id, origemTipo: null });
    expect([Number(pagar[0].valor), Number(pagar[0].valorPago)]).toEqual([400, 400]);
    expect(pagar[0].categoria.nome).toBe("Compra de mercadorias (estoque)");
    expect(pagar[0].descricao).toBe(`Bem recebido em troca – Venda de nº ${v.numero} (1/2)`);
    expect(situacaoConta(rec[0]).rotulo).toBe("Compensada");
    // fora do fluxo de caixa: não entrou nem saiu dinheiro
    const fluxo = await fluxoCaixa({ de: new Date("2026-12-01"), ate: new Date("2026-12-31"), hoje: new Date("2026-12-16") });
    expect(fluxo.linhas.map((l) => [l.tipo, l.valor, l.realizado])).toEqual([["RECEBER", 600, false]]);
  });

  it("cancelar a venda desfaz a troca sem pedir estorno; a conta em dinheiro recebida continua pedindo", async () => {
    const v = await ped.salvarPedido(pedido(), u);
    const previa = await ped.previaCancelamento(v.id);
    expect(previa.recebido).toBe(0);
    expect(previa.desfazer.join(" ")).toMatch(/Desfaz a troca \/ permuta de R\$\s400,00/);
    expect(previa.avisos.join(" ")).toMatch(/bem recebido na troca não volta sozinho/);
    const { rec } = await contasDaVenda(v.id);
    await prisma.$transaction((tx) => baixarLancamento(tx, rec[1].id, { data: new Date("2026-12-20"), contaBancariaId: caixa }));
    await expect(ped.cancelarVenda(v.id, u)).rejects.toThrow(/uma conta já recebida/);
    await prisma.$transaction((tx) => estornarLancamento(tx, rec[1].id));
    await ped.cancelarVenda(v.id, u);
    expect(await prisma.lancamento.count()).toBe(0);
  });

  it("editar a venda refaz a compensação com o valor novo, sem duplicar a conta a pagar", async () => {
    const v = await ped.salvarPedido(pedido(), u);
    const d = pedido();
    d.parcelas = [{ ...d.parcelas[0], valor: "700,00" }, { ...d.parcelas[1], valor: "300,00" }];
    await ped.salvarPedido(d, u, v.id);
    const { rec, pagar } = await contasDaVenda(v.id);
    expect(rec.map((r) => [Number(r.valor), r.compensado])).toEqual([[700, true], [300, false]]);
    expect(pagar.map((p) => Number(p.valor))).toEqual([700]);
    expect(await prisma.lancamento.count({ where: { tipo: "PAGAR" } })).toBe(1);
  });

  it("estorno: pela conta a pagar não deixa; pela conta a receber reabre e apaga a conta a pagar; a forma não troca enquanto compensada", async () => {
    const v = await ped.salvarPedido(pedido(), u);
    const { rec, pagar } = await contasDaVenda(v.id);
    await expect(prisma.$transaction((tx) => estornarLancamento(tx, pagar[0].id))).rejects.toThrow(/estorne a conta a receber/);
    await expect(prisma.$transaction((tx) => trocarFormaDaConta(tx, rec[0].id, pix))).rejects.toThrow(/compensada por troca/);
    await prisma.$transaction((tx) => estornarLancamento(tx, rec[0].id));
    expect(await prisma.lancamento.findUniqueOrThrow({ where: { id: rec[0].id } })).toMatchObject({ pagoEm: null, valorPago: null, compensado: false });
    expect(await prisma.lancamento.count({ where: { permutaDeId: rec[0].id } })).toBe(0);
  });

  it("baixa manual escolhendo troca / permuta compensa a conta em vez de entrar no caixa", async () => {
    const d = pedido();
    d.parcelas = [{ ...d.parcelas[1], valor: "1000,00" }];
    const v = await ped.salvarPedido({ ...d, numParcelas: "1" }, u);
    const { rec } = await contasDaVenda(v.id);
    expect(rec[0]).toMatchObject({ pagoEm: null, compensado: false });
    const r = await prisma.$transaction((tx) => baixarLancamento(tx, rec[0].id, { data: new Date("2026-12-18"), contaBancariaId: caixa, formaPagamentoId: permuta }));
    expect(r).toMatchObject({ compensado: true, contaBancariaId: null, formaPagamentoId: permuta });
    const pagar = await prisma.lancamento.findMany({ where: { permutaDeId: rec[0].id } });
    expect(pagar.map((p) => [Number(p.valor), p.compensado, p.pagoEm?.toISOString().slice(0, 10)])).toEqual([[1000, true, "2026-12-18"]]);
    // conta já recebida em dinheiro não vira troca só trocando a forma
    await prisma.$transaction((tx) => estornarLancamento(tx, rec[0].id));
    await prisma.$transaction((tx) => baixarLancamento(tx, rec[0].id, { data: new Date("2026-12-18"), contaBancariaId: caixa, formaPagamentoId: pix }));
    await expect(prisma.$transaction((tx) => trocarFormaDaConta(tx, rec[0].id, permuta))).rejects.toThrow(/estorne a baixa e baixe de novo/);
  });

  it("PDV: a parte em troca não entra no saldo do caixa; o plano de contas do bem pode ser o da forma", async () => {
    const despesa = await prisma.categoriaFinanceira.findUniqueOrThrow({ where: { empresaId_nome_tipo: { empresaId: LOJA_ATUAL, nome: "Outras despesas", tipo: "PAGAR" } } });
    await prisma.formaPagamento.update({ where: { id: permuta }, data: { categoriaPermutaId: despesa.id } });
    const din = await prisma.formaPagamento.findUniqueOrThrow({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: "Dinheiro" } } });
    const v = await vendas.vendaBalcao({ clienteId: cli, itens: [{ produtoId: prod, quantidade: 1 }], pagamentos: [{ formaPagamentoId: permuta, valor: 300 }, { formaPagamentoId: din.id, valor: 700 }] });
    const ls = await prisma.lancamento.findMany({ where: { OR: [{ origemId: v.id }, { permutaDe: { is: { origemId: v.id } } }] }, include: { categoria: true } });
    const noCaixa = ls.filter((l) => l.contaBancariaId === caixa);
    expect(noCaixa.map((l) => [l.tipo, Number(l.valorPago)])).toEqual([["RECEBER", 700]]);
    const pagar = ls.find((l) => l.tipo === "PAGAR")!;
    expect(pagar).toMatchObject({ compensado: true, contaBancariaId: null });
    expect([Number(pagar.valor), pagar.categoria.nome]).toEqual([300, "Outras despesas"]);
  });
});

describe("loja de veículos: usado na troca", () => {
  let auto = "", carro = "", avista = "";
  const naAuto = <T>(fn: () => Promise<T>) => naLoja(auto, fn);
  const vendedor = { id: "u1", nome: "Vendedor" }, gerente = { id: "g1", nome: "Gerente" };

  const dadosCarro = (): DadosProduto => ({
    nome: "Jeep Compass Longitude 2021/2022", codigo: "V1", gtin: "", grupoId: "", controlaEstoque: true, emiteNota: true, possuiVariacoes: false, possuiComposicao: false,
    unidade: "UN", converte: false, unidadeCompra: "", fatorConversao: "1", ativo: true, vendidoSeparadamente: true, vendePdv: false, comissao: "",
    camposExtras: {}, peso: "", largura: "", altura: "", comprimento: "", descricao: "", custo: "100.000,00", despesasAcessorias: "0", outrasDespesas: "0",
    valores: [{ tipoValorId: avista, nome: "À vista", lucroSugerido: "0", lucroUtilizado: "0", valor: "120.000,00", ativo: true }],
    estoqueMinimo: "", estoqueMaximo: "", quantidadeInicial: "1", localId: loc, ncm: "87032310", cest: "", origem: "0", codigoBeneficio: "",
    pesoLiquido: "", pesoBruto: "", numeroFci: "", produtoEspecifico: "Não usar", cfopInterno: "", cfopExterno: "", csosn: "", cstIcms: "", aliquotaIcms: "",
    cstPis: "", cstCofins: "", cClassTrib: "", fornecedores: [], lojas: [auto], variacoes: [], componentes: [],
    veiculo: { ...VEICULO_VAZIO, marca: "Jeep", modelo: "Compass", versao: "Longitude", anoFabricacao: "2021", anoModelo: "2022", placa: "RTA4B56", km: "38.000" },
  });
  const usado = () => ({
    ...vis.VISTORIA_VAZIA(), marca: "Chevrolet", modelo: "Onix", versao: "1.0 LT", anoFabricacao: "2019", anoModelo: "2020", placa: "QWE1R23", km: "62.500", clienteId: cli,
    itens: ITENS_VISTORIA.map((i) => ({ chave: i.chave, estado: "OK" as const, obs: "", custo: "" })), valorFipe: "58.000,00", valorPretendido: "56.000,00", valorAvaliado: "50.000,00", concluida: true,
  });

  beforeEach(async () => {
    // a loja de veículos é a única empresa (a principal): a estrutura padrão (situações, formas, plano de contas) já é dela
    auto = (await prisma.empresa.create({ data: { razaoSocial: "FLY AUTO VEICULOS LTDA", cnpj: "12965283000195", segmento: "VEICULOS" } })).id;
    limparCacheLojas();
    avista = (await prisma.tipoValor.create({ data: { nome: "À vista", padrao: true, uso: "AVISTA" } })).id;
    carro = (await naAuto(() => prodLib.salvarProduto(dadosCarro(), null))).id;
  });

  it("proposta aprovada com usado + Pix: a venda nasce com as parcelas, lança a compra do usado compensada e a vistoria mostra onde ele foi parar", async () => {
    const { vistoria, proposta, venda } = await naAuto(async () => {
      const vistoria = await vis.salvarVistoria(usado(), vendedor);
      const proposta = await neg.salvarNegociacao({
        produtoId: carro, clienteId: cli, interessado: "", telefone: "", vendedorId: "", tabela: "AVISTA", valorProposta: "118.000,00", validade: "", observacoes: "",
        pagamentos: [{ tipo: "TROCA", valor: "52.000,00", vistoriaId: vistoria.id }, { tipo: "PIX", valor: "66.000,00" }],
      }, vendedor, true);
      await neg.analisarNegociacao(proposta.id, "APROVAR", "", "", gerente);
      const n = (await neg.negociacaoCompleta(proposta.id))!;
      // "Gerar venda": uma parcela por pagamento, com a forma de pagamento da empresa
      const parcelas = await parcelasDaProposta(n.pagamentos, "2026-12-16");
      const formas = new Map((await prisma.formaPagamento.findMany()).map((f) => [f.id, f.nome]));
      expect(parcelas.map((p) => [formas.get(p.formaPagamentoId), p.valor])).toEqual([["Troca / Permuta", "52.000,00"], ["PIX", "66.000,00"]]);
      expect(parcelas[0].observacao).toBe(`Usado na troca: Chevrolet Onix 1.0 LT 2020 QWE1R23 (vistoria nº ${vistoria.numero})`);
      const venda = await ped.salvarPedido(pedido({
        produtos: [{ produtoId: carro, nome: "Jeep Compass", codigo: "V1", unidade: "UN", detalhes: "", quantidade: "1", tipoValorId: avista, valorUnit: "118.000,00", desconto: "0", descontoPct: false }],
        parcelas,
      }), u);
      return { vistoria, proposta, venda };
    });
    const { rec, pagar } = await contasDaVenda(venda.id);
    expect(rec.map((r) => [Number(r.valor), r.compensado])).toEqual([[52000, true], [66000, false]]);
    expect(pagar).toHaveLength(1);
    expect(pagar[0].descricao).toBe(`Compra do usado Chevrolet Onix 1.0 LT 2020 QWE1R23 (vistoria nº ${vistoria.numero}) – troca na venda nº ${venda.numero}`);
    expect(pagar[0]).toMatchObject({ pessoaId: cli, compensado: true, empresaId: venda.empresaId });
    expect(pagar[0].observacao).toMatch(/ainda não entrou no estoque/);
    await naAuto(async () => {
      expect(await prisma.negociacao.findUniqueOrThrow({ where: { id: proposta.id } })).toMatchObject({ situacao: "VENDIDA", vendaRef: venda.id });
      // o custo de entrada do usado é o valor pelo qual ele entrou na troca (52 mil), não o avaliado (50 mil)
      expect(await trocaDaVistoria(vistoria)).toEqual({ venda: { id: venda.id, numero: venda.numero }, valor: 52000, conta: { id: pagar[0].id, valor: 52000 } });
      // venda cancelada: a troca se desfaz e a proposta volta a ficar aprovada
      await ped.cancelarVenda(venda.id, u);
      expect(await prisma.lancamento.count()).toBe(0);
      expect(await prisma.negociacao.findUniqueOrThrow({ where: { id: proposta.id } })).toMatchObject({ situacao: "APROVADA", vendaRef: null });
      expect(await trocaDaVistoria(vistoria)).toBeNull();
    });
  });

  it("financiamento na proposta cria a forma Financiamento; dois usados numa parcela só viram duas contas a pagar", async () => {
    await naAuto(async () => {
      const v1 = await vis.salvarVistoria(usado(), vendedor);
      const v2 = await vis.salvarVistoria({ ...usado(), marca: "Honda", modelo: "Biz", versao: "125", placa: "ABC1D23", valorAvaliado: "8.000,00" }, vendedor);
      const proposta = await neg.salvarNegociacao({
        produtoId: carro, clienteId: cli, interessado: "", telefone: "", vendedorId: "", tabela: "AVISTA", valorProposta: "118.000,00", validade: "", observacoes: "",
        pagamentos: [{ tipo: "TROCA", valor: "50.000,00", vistoriaId: v1.id }, { tipo: "TROCA", valor: "8.000,00", vistoriaId: v2.id }, { tipo: "DINHEIRO", valor: "60.000,00" }],
      }, vendedor, true);
      await neg.analisarNegociacao(proposta.id, "APROVAR", "", "", gerente);
      const semForma = await parcelasDaProposta([{ tipo: "FINANCIAMENTO", valor: 60000, vezes: null, retorno: "R3", prazo: 48, parcela: 1760.4, observacao: null, financeira: { nome: "Banco Teste" }, vistoria: null }], "2026-12-16");
      const fin = await prisma.formaPagamento.findUniqueOrThrow({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: FORMA_FINANCIAMENTO } } });
      expect(semForma[0]).toMatchObject({ formaPagamentoId: fin.id, observacao: "Banco Teste · R3 · 48x de R$ 1.760,40" });
      // quem fechou a venda juntou os dois usados numa parcela de troca
      const din = await prisma.formaPagamento.findUniqueOrThrow({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: "Dinheiro" } } });
      const venda = await ped.salvarPedido(pedido({
        produtos: [{ produtoId: carro, nome: "Jeep Compass", codigo: "V1", unidade: "UN", detalhes: "", quantidade: "1", tipoValorId: avista, valorUnit: "118.000,00", desconto: "0", descontoPct: false }],
        parcelas: [
          { vencimento: "2026-12-16", valor: "58.000,00", formaPagamentoId: permuta, observacao: "", bandeira: "", vezes: "" },
          { vencimento: "2026-12-16", valor: "60.000,00", formaPagamentoId: din.id, observacao: "", bandeira: "", vezes: "" },
        ],
      }), u);
      const { pagar } = await contasDaVenda(venda.id);
      expect(pagar.map((p) => [Number(p.valor), p.descricao.slice(0, 30)]).sort((a, b) => Number(b[0]) - Number(a[0]))).toEqual([[50000, "Compra do usado Chevrolet Onix"], [8000, "Compra do usado Honda Biz 125 "]]);
    });
  });
});
