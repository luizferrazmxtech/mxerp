import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const prod = await import("@/lib/itens/produtos");
const { naLoja } = await import("@/lib/empresa/loja");
const fin = await import("@/lib/veiculos/financeiras");
const vis = await import("@/lib/veiculos/vistorias");
const neg = await import("@/lib/veiculos/negociacoes");
const { listarVeiculos } = await import("@/lib/veiculos/lista");
const { precosDosProdutos, tabelasDeUso, doisPrecos } = await import("@/lib/veiculos/precos");
const { calcularFinanciamento, resumoVistoria, ITENS_VISTORIA } = await import("@/lib/veiculos/negocio");
const { VEICULO_VAZIO } = await import("@/lib/veiculos/tipos");
const { menuDoPapel } = await import("@/components/shell/menu");
type DadosProduto = import("@/lib/itens/tipos").DadosProduto;
type DadosNegociacao = import("@/lib/veiculos/negocio").DadosNegociacao;
type DadosFinanceira = import("@/lib/veiculos/financeiras").DadosFinanceira;

beforeAll(() => execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" }));

let localId = "", avista = "", parcelado = "", auto = "", pecas = "", cli = "", carro = "";
const u = { id: "u1", nome: "Vendedor Teste" }, gerente = { id: "g1", nome: "Gerente Teste" };
/** Tudo roda como a empresa que é loja de veículos, salvo quando o teste troca. */
const naAuto = <T>(fn: () => Promise<T>) => naLoja(auto, fn);

const dadosProduto = (m: Partial<DadosProduto> = {}): DadosProduto => ({
  nome: "Jeep Compass Longitude 2021/2022", codigo: "V1", gtin: "", grupoId: "", controlaEstoque: true, emiteNota: true, possuiVariacoes: false, possuiComposicao: false,
  unidade: "UN", converte: false, unidadeCompra: "", fatorConversao: "1", ativo: true, vendidoSeparadamente: true, vendePdv: false, comissao: "",
  camposExtras: {}, peso: "", largura: "", altura: "", comprimento: "", descricao: "", custo: "100.000,00", despesasAcessorias: "0", outrasDespesas: "0",
  valores: [
    { tipoValorId: avista, nome: "À vista", lucroSugerido: "0", lucroUtilizado: "0", valor: "120.000,00", ativo: true },
    { tipoValorId: parcelado, nome: "Parcelado", lucroSugerido: "0", lucroUtilizado: "0", valor: "126.000,00", ativo: true },
  ],
  estoqueMinimo: "", estoqueMaximo: "", quantidadeInicial: "1", localId, ncm: "87032310", cest: "", origem: "0", codigoBeneficio: "",
  pesoLiquido: "", pesoBruto: "", numeroFci: "", produtoEspecifico: "Não usar", cfopInterno: "", cfopExterno: "", csosn: "", cstIcms: "", aliquotaIcms: "",
  cstPis: "", cstCofins: "", cClassTrib: "", fornecedores: [], lojas: [auto], variacoes: [], componentes: [],
  veiculo: { ...VEICULO_VAZIO, marca: "Jeep", modelo: "Compass", versao: "Longitude", anoFabricacao: "2021", anoModelo: "2022", placa: "RTA4B56", km: "38.000" }, ...m,
});

const financeira = (m: Partial<DadosFinanceira> = {}): DadosFinanceira => ({
  nome: "Banco Teste", cnpj: "", contato: "", telefone: "", email: "", ativo: true, observacoes: "",
  retornos: [{ codigo: "R0", percentual: "0" }, { codigo: "r3", percentual: "3,6" }], prazos: ["48", "24"],
  coeficientes: { "R0|24": "0,04707", "R3|24": "0,04890", "R3|48": "0,02934" }, ...m,
});

const vistoria = (m: Partial<import("@/lib/veiculos/negocio").DadosVistoria> = {}) => ({
  ...vis.VISTORIA_VAZIA(), marca: "Chevrolet", modelo: "Onix", versao: "1.0 LT", anoFabricacao: "2019", anoModelo: "2019", placa: "QWE1R23", km: "62.500", proprietario: "Fulano",
  itens: ITENS_VISTORIA.map((i) => (i.chave === "ext_pneus" ? { chave: i.chave, estado: "PROBLEMA" as const, obs: "4 pneus carecas", custo: "1.800,00" }
    : i.chave === "ext_pintura" ? { chave: i.chave, estado: "ATENCAO" as const, obs: "riscos na porta", custo: "600,00" } : { chave: i.chave, estado: "OK" as const, obs: "", custo: "" })),
  valorFipe: "58.000,00", valorPretendido: "56.000,00", valorAvaliado: "50.000,00", concluida: true, ...m,
});

const proposta = (m: Partial<DadosNegociacao> = {}): DadosNegociacao => ({
  produtoId: carro, clienteId: cli, interessado: "", telefone: "", vendedorId: "", tabela: "AVISTA", valorProposta: "118.000,00", validade: "", observacoes: "",
  pagamentos: [{ tipo: "PIX", valor: "118.000,00" }], ...m,
});

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "NegociacaoPagamento","Negociacao","Vistoria","Financeira","Veiculo","VendaItem","Venda","HistoricoValor","ProdutoValor","ItemFornecedor","Anexo","Reserva","MovimentoEstoque","Saldo","Produto","TipoValor","Local","Deposito","Sequencia","Pessoa","Empresa" CASCADE`);
  pecas = (await prisma.empresa.create({ data: { razaoSocial: "FLY AUTO PECAS LTDA", cnpj: "11222333000181", createdAt: new Date("2026-01-01") } })).id;
  auto = (await prisma.empresa.create({ data: { razaoSocial: "FLY AUTO VEICULOS LTDA", cnpj: "12965283000195", segmento: "VEICULOS" } })).id;
  const { limparCacheLojas } = await import("@/lib/empresa/loja");
  limparCacheLojas();
  const dep = await prisma.deposito.create({ data: { nome: "Pátio", empresaId: auto } });
  localId = (await prisma.local.create({ data: { depositoId: dep.id, codigo: "P1" } })).id;
  avista = (await prisma.tipoValor.create({ data: { nome: "À vista", padrao: true, uso: "AVISTA" } })).id;
  parcelado = (await prisma.tipoValor.create({ data: { nome: "Parcelado", uso: "PARCELADO" } })).id;
  cli = (await prisma.pessoa.create({ data: { nome: "Cliente Comprador", cliente: true } })).id;
  carro = (await naAuto(() => prod.salvarProduto(dadosProduto(), null))).id;
});

describe("tabela de valor à vista e parcelado", () => {
  it("acha os dois preços do produto pelas tabelas marcadas e mostra nos veículos", async () => {
    await naAuto(async () => {
      const t = await tabelasDeUso();
      expect([t.avista?.nome, t.parcelado?.nome]).toEqual(["À vista", "Parcelado"]);
      expect((await precosDosProdutos([carro])).get(carro)).toEqual({ avista: 120000, parcelado: 126000 });
      const { linhas } = await listarVeiculos({});
      expect(linhas[0]).toMatchObject({ avista: 120000, parcelado: 126000, propostas: 0 });
    });
  });

  it("sem tabela parcelada, só a à vista: o parcelado é o preço padrão; sem nenhuma, não há parcelado", () => {
    const so = { avista: { id: "a", nome: "À vista", uso: "AVISTA", lojas: [] }, parcelado: null };
    expect(doisPrecos(100, { avista: 95, parcelado: null }, so)).toEqual({ avista: 95, parcelado: 100 });
    expect(doisPrecos(100, undefined, { avista: null, parcelado: null })).toEqual({ avista: 100, parcelado: null });
  });
});

describe("financeiras", () => {
  it("grava retornos, prazos e coeficientes e calcula parcela e retorno da loja", async () => {
    const f = await naAuto(() => fin.salvarFinanceira(financeira()));
    expect(f.prazos).toEqual([24, 48]);
    expect(f.retornos).toEqual([{ codigo: "R0", percentual: 0 }, { codigo: "R3", percentual: 3.6 }]);
    expect(f.coeficientes).toEqual({ "R0|24": 0.04707, "R3|24": 0.0489, "R3|48": 0.02934 });
    // R$ 60.000 em 48x no R3: parcela = 60.000 × 0,02934; retorno = 3,6% de 60.000
    expect(calcularFinanciamento(60000, 0.02934, 3.6, 48)).toEqual({ parcela: 1760.4, valorRetorno: 2160, totalCliente: 84499.2, juros: 24499.2, entraNaLoja: 62160 });
  });

  it("recusa retorno repetido, coeficiente absurdo e nome repetido; só existe na loja de veículos", async () => {
    await expect(naAuto(() => fin.salvarFinanceira(financeira({ retornos: [{ codigo: "R1", percentual: "1" }, { codigo: "r1", percentual: "2" }] })))).rejects.toThrow(/repetido/);
    await expect(naAuto(() => fin.salvarFinanceira(financeira({ coeficientes: { "R0|24": "0,01" } })))).rejects.toThrow(/menor que 1\/24/);
    await naAuto(() => fin.salvarFinanceira(financeira()));
    await expect(naAuto(() => fin.salvarFinanceira(financeira({ nome: "banco teste" })))).rejects.toThrow(/Já existe/);
    await expect(naLoja(pecas, () => fin.salvarFinanceira(financeira({ nome: "Outro" })))).rejects.toThrow(/não é uma loja de veículos/);
    expect(await naLoja(pecas, () => prisma.financeira.count())).toBe(0);
    expect(await naAuto(() => prisma.financeira.count())).toBe(1);
  });
});

describe("vistoria do usado", () => {
  it("soma os reparos, dá a nota e numera por empresa", async () => {
    const v = await naAuto(() => vis.salvarVistoria(vistoria(), u));
    expect(v).toMatchObject({ numero: 1, situacao: "CONCLUIDA", placa: "QWE1R23", km: 62500, avaliadorNome: "Vendedor Teste" });
    expect(Number(v.custoReparos)).toBe(2400);
    const r = resumoVistoria(v.itens as { estado: string; custo?: number }[]);
    expect(r).toMatchObject({ PROBLEMA: 1, ATENCAO: 1, OK: ITENS_VISTORIA.length - 2, reparos: 2400 });
    expect(r.nota).toBeGreaterThan(9);
    const { linhas } = await naAuto(() => vis.listarVistorias({}));
    expect(linhas[0]).toMatchObject({ titulo: "Chevrolet Onix 1.0 LT 2019", problemas: 1, reparos: 2400, valorAvaliado: 50000 });
    expect((await naLoja(pecas, () => vis.listarVistorias({ sit: "todas" }))).linhas).toHaveLength(0);
  });

  it("não conclui sem valor avaliado nem com placa inválida", async () => {
    await expect(naAuto(() => vis.salvarVistoria(vistoria({ valorAvaliado: "" }), u))).rejects.toThrow(/valor avaliado/);
    await expect(naAuto(() => vis.salvarVistoria(vistoria({ placa: "12345" }), u))).rejects.toThrow(/Placa/);
  });
});

describe("negociações", () => {
  it("proposta com usado na troca, financiamento e Pix vai para análise com parcela e retorno calculados", async () => {
    const [f, v] = await naAuto(async () => [await fin.salvarFinanceira(financeira()), await vis.salvarVistoria(vistoria(), u)] as const);
    const n = await naAuto(() => neg.salvarNegociacao(proposta({
      tabela: "PARCELADO", valorProposta: "124.000,00",
      pagamentos: [
        { tipo: "TROCA", valor: "52.000,00", vistoriaId: v.id },
        { tipo: "FINANCIAMENTO", valor: "60.000,00", financeiraId: f.id, retorno: "R3", prazo: "48" },
        { tipo: "PIX", valor: "12.000,00" },
      ],
    }), u, true));
    expect(n).toMatchObject({ numero: 1, situacao: "ANALISE", tabela: "PARCELADO", vendedorNome: "Vendedor Teste" });
    expect(Number(n.valorTabela)).toBe(126000);
    const c = (await naAuto(() => neg.negociacaoCompleta(n.id)))!;
    const financ = c.pagamentos.find((p) => p.tipo === "FINANCIAMENTO")!;
    expect([Number(financ.parcela), Number(financ.valorRetorno), Number(financ.coeficiente), Number(financ.retornoPerc), financ.prazo]).toEqual([1760.4, 2160, 0.02934, 3.6, 48]);
    expect(c.pagamentos.find((p) => p.tipo === "TROCA")!.vistoria!.numero).toBe(1);
    const { linhas, resumo } = await naAuto(() => neg.listarNegociacoes({}));
    expect(linhas[0]).toMatchObject({ veiculo: "Jeep Compass Longitude 2022", cliente: "Cliente Comprador", diferenca: -2000, troca: 52000, financiado: 60000, retorno: 2160 });
    expect(resumo.analise).toHaveLength(1);
    expect((await naAuto(() => listarVeiculos({}))).linhas[0].propostas).toBe(1);
    // outra empresa não enxerga a proposta nem na lista nem abrindo pelo endereço
    expect((await naLoja(pecas, () => neg.listarNegociacoes({ sit: "todas" }))).linhas).toHaveLength(0);
    expect(await naLoja(pecas, () => neg.negociacaoCompleta(n.id))).toBeNull();
    // vistoria em proposta não pode ser cancelada
    await expect(naAuto(() => vis.cancelarVistoria(v.id))).rejects.toThrow(/proposta nº 1/);
  });

  it("só envia para análise com cliente e pagamentos fechando; rascunho aceita incompleto", async () => {
    await expect(naAuto(() => neg.salvarNegociacao(proposta({ pagamentos: [{ tipo: "PIX", valor: "100.000,00" }] }), u, true))).rejects.toThrow(/faltam R\$\s18\.000,00/);
    await expect(naAuto(() => neg.salvarNegociacao(proposta({ clienteId: "" }), u, true))).rejects.toThrow(/Informe o cliente/);
    await expect(naAuto(() => neg.salvarNegociacao(proposta({ pagamentos: [{ tipo: "TROCA", valor: "118.000,00" }] }), u, true))).rejects.toThrow(/vistoria/);
    const r = await naAuto(() => neg.salvarNegociacao(proposta({ pagamentos: [] }), u, false));
    expect(r.situacao).toBe("RASCUNHO");
    // veículo de outra empresa ou produto comum não entra em proposta
    const peca = await naLoja(pecas, () => prod.salvarProduto(dadosProduto({ codigo: "P1", nome: "Filtro", veiculo: undefined, lojas: [pecas], localId: "", quantidadeInicial: "" }), null));
    await expect(naAuto(() => neg.salvarNegociacao(proposta({ produtoId: peca.id }), u, true))).rejects.toThrow(/veículo desta loja/);
    await expect(naLoja(pecas, () => neg.salvarNegociacao(proposta(), u, true))).rejects.toThrow(/não é uma loja de veículos/);
  });

  it("gerente devolve com contraproposta, vendedor reenvia, gerente aprova e a venda marca como vendida", async () => {
    const n = await naAuto(() => neg.salvarNegociacao(proposta({ valorProposta: "110.000,00", pagamentos: [{ tipo: "DINHEIRO", valor: "110.000,00" }] }), u, true));
    await expect(naAuto(() => neg.analisarNegociacao(n.id, "RECUSAR", "", "", gerente))).rejects.toThrow(/motivo/);
    await expect(naAuto(() => neg.analisarNegociacao(n.id, "CONTRAPROPOSTA", "mínimo", "", gerente))).rejects.toThrow(/valor da contraproposta/);
    const c = await naAuto(() => neg.analisarNegociacao(n.id, "CONTRAPROPOSTA", "Mínimo 116 mil", "116.000,00", gerente));
    expect(c).toMatchObject({ situacao: "CONTRAPROPOSTA", analisadoPorNome: "Gerente Teste" });
    expect(Number(c.valorContraproposta)).toBe(116000);
    // vendedor ajusta e reenvia: volta para análise
    const r = await naAuto(() => neg.salvarNegociacao(proposta({ valorProposta: "116.000,00", pagamentos: [{ tipo: "TRANSFERENCIA", valor: "116.000,00" }] }), u, true, n.id));
    expect(r).toMatchObject({ id: n.id, numero: 1, situacao: "ANALISE" });
    const a = await naAuto(() => neg.analisarNegociacao(n.id, "APROVAR", "", "", gerente));
    expect(a.situacao).toBe("APROVADA");
    // aprovada não muda mais
    await expect(naAuto(() => neg.salvarNegociacao(proposta(), u, true, n.id))).rejects.toThrow(/já foi decidida/);
    await expect(naAuto(() => neg.analisarNegociacao(n.id, "RECUSAR", "x", "", gerente))).rejects.toThrow(/não está em análise/);
    // a venda do veículo para o cliente fecha a proposta
    await naAuto(async () => {
      const v = await prisma.venda.create({ data: { numero: 1, clienteId: cli, situacao: "ABERTA", total: 116000, itens: { create: [{ produtoId: carro, quantidade: 1, valorUnit: 116000, custoUnit: 100000, subtotal: 116000 }] } } });
      await neg.marcarVendidas();
      expect(await prisma.negociacao.findUniqueOrThrow({ where: { id: n.id } })).toMatchObject({ situacao: "VENDIDA", vendaRef: v.id });
    });
    await expect(naAuto(() => neg.cancelarNegociacao(n.id))).rejects.toThrow(/já virou venda/);
  });
});

describe("menu da loja de veículos", () => {
  it("o grupo Veículos (estoque, negociações, vistorias e financeiras) só aparece na empresa do segmento", () => {
    const grupo = (o?: { veiculos?: boolean }, papel: "ADMIN" | "OPERADOR" = "ADMIN") => menuDoPapel(papel, undefined, o).find((g) => g.rotulo === "Veículos")?.filhos?.map((f) => f.href);
    expect(grupo()).toBeUndefined();
    expect(grupo({ veiculos: true })).toEqual(["/veiculos", "/veiculos/negociacoes", "/veiculos/vistorias", "/veiculos/financeiras"]);
    // a tabela das financeiras é da gerência
    expect(grupo({ veiculos: true }, "OPERADOR")).toEqual(["/veiculos", "/veiculos/negociacoes", "/veiculos/vistorias"]);
  });
});
