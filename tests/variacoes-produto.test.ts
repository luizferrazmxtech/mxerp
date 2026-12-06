import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const prod = await import("@/lib/itens/produtos");
const { whereProdutos } = await import("@/lib/itens/filtros");
const { buscarEstoque } = await import("@/lib/estoque/consultas");
const { whereProdutosInventario } = await import("@/lib/estoque/documentos");
const { saida } = await import("@/lib/estoque/estoque");
const { combinacoes, nomeVariacao } = await import("@/lib/itens/variacoes");
type DadosProduto = import("@/lib/itens/tipos").DadosProduto;

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

const COR = "Cor (teste)", TAM = "Tamanho (teste)";
let localId = "";
let varejo = "";
let cor = "";
let tam = "";
beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "HistoricoValor","ProdutoValor","ItemFornecedor","Anexo","Reserva","MovimentoEstoque","Saldo","Produto","TipoValor","Local","Deposito","Sequencia" CASCADE`);
  const dep = await prisma.deposito.create({ data: { nome: "Loja" } });
  localId = (await prisma.local.create({ data: { depositoId: dep.id, codigo: "A1" } })).id;
  varejo = (await prisma.tipoValor.create({ data: { nome: "Varejo", lucro: 100, padrao: true } })).id;
  // grades próprias do teste (a tabela Grade é semeada pela migração: não apagar as outras)
  await prisma.grade.deleteMany({ where: { nome: { in: [COR, TAM] } } });
  cor = (await prisma.grade.create({ data: { nome: COR, variacoes: ["Preto", "Azul"] } })).id;
  tam = (await prisma.grade.create({ data: { nome: TAM, variacoes: ["P", "M"] } })).id;
});

const linhas = () => combinacoes([{ id: cor, nome: COR, variacoes: ["Preto", "Azul"] }, { id: tam, nome: TAM, variacoes: ["P", "M"] }])
  .map((a, i) => ({ atributos: a, nome: nomeVariacao(a, [COR, TAM]), codigo: "", gtin: i === 0 ? "7890000000017" : "", preco: "", quantidadeInicial: String(i + 1), ativo: true }));

const dados = (m: Partial<DadosProduto> = {}): DadosProduto => ({
  nome: "Vestido Floral", codigo: "500", gtin: "", grupoId: "", controlaEstoque: true, emiteNota: true, possuiVariacoes: true, possuiComposicao: false,
  gradeIds: [cor, tam], unidade: "UN", converte: false, unidadeCompra: "", fatorConversao: "1", ativo: true, vendidoSeparadamente: true, vendePdv: true, comissao: "",
  camposExtras: {}, peso: "", largura: "", altura: "", comprimento: "", descricao: "", custo: "50,00", despesasAcessorias: "0", outrasDespesas: "0",
  valores: [{ tipoValorId: varejo, nome: "Varejo", lucroSugerido: "100", lucroUtilizado: "100", valor: "100,00", ativo: true }],
  estoqueMinimo: "", estoqueMaximo: "", quantidadeInicial: "", localId, ncm: "6204.42.00", cest: "", origem: "0", codigoBeneficio: "",
  pesoLiquido: "", pesoBruto: "", numeroFci: "", produtoEspecifico: "Não usar", cfopInterno: "", cfopExterno: "", csosn: "", cstIcms: "", aliquotaIcms: "",
  cstPis: "", cstCofins: "", cClassTrib: "", fornecedores: [], lojas: ["loja1"], variacoes: linhas(), componentes: [], ...m,
});

describe("variações de produto (cor, tamanho)", () => {
  it("gera combinações na ordem das grades", () => {
    const l = linhas();
    expect(l.map((x) => x.nome)).toEqual(["Preto / P", "Preto / M", "Azul / P", "Azul / M"]);
  });

  it("cria cada variação como produto filho com código, código de barras, preço, fiscal e estoque próprios", async () => {
    const pai = await prod.salvarProduto(dados(), null);
    const filhos = await prisma.produto.findMany({ where: { paiId: pai.id }, orderBy: { codigo: "asc" }, include: { saldos: true, valores: true } });
    expect(filhos.map((f) => [f.codigo, f.nome])).toEqual([
      ["500-1", "Vestido Floral - Preto / P"], ["500-2", "Vestido Floral - Preto / M"], ["500-3", "Vestido Floral - Azul / P"], ["500-4", "Vestido Floral - Azul / M"],
    ]);
    expect(filhos[0].gtin).toBe("7890000000017");
    expect(filhos.every((f) => f.ncm === "62044200" && Number(f.precoVenda) === 100 && Number(f.custo) === 50)).toBe(true);
    expect(filhos.map((f) => Number(f.saldos[0]?.quantidade ?? 0))).toEqual([1, 2, 3, 4]);
    // o principal não tem estoque próprio; a lista soma as variações
    expect(await prisma.saldo.count({ where: { produtoId: pai.id } })).toBe(0);
    expect((await prod.estoquesDe([pai.id])).get(pai.id)!.fisico).toBe(10);
  });

  it("venda/PDV/inventário veem as variações e a lista de produtos mostra o principal", async () => {
    const pai = await prod.salvarProduto(dados(), null);
    const porGtin = await buscarEstoque("7890000000017", 15);
    expect(porGtin.map((x) => x.nome)).toEqual(["Vestido Floral - Preto / P"]);
    const porNome = await buscarEstoque("vestido", 15);
    expect(porNome).toHaveLength(4);
    expect(porNome.some((x) => x.id === pai.id)).toBe(false);

    const lista = await prisma.produto.findMany({ where: await whereProdutos({ q: "7890000000017" }), select: { id: true } });
    expect(lista.map((x) => x.id)).toEqual([pai.id]);
    const mov = await prisma.produto.count({ where: await whereProdutos({ q: "vestido" }, { variacoes: "separadas" }) });
    expect(mov).toBe(4);
    expect(await prisma.produto.count({ where: whereProdutosInventario("TODOS", []) })).toBe(4);
  });

  it("editar: renomeia, preço próprio, nova variação e remove (inativa se teve movimento)", async () => {
    const pai = await prod.salvarProduto(dados(), null);
    const filhos = await prisma.produto.findMany({ where: { paiId: pai.id }, orderBy: { codigo: "asc" } });
    await prisma.$transaction((tx) => saida(tx, { produtoId: filhos[3].id, localId, quantidade: 1, origemTipo: "AJUSTE" }));
    const vs = filhos.map((f) => ({ id: f.id, atributos: f.atributos as Record<string, string>, nome: f.variacaoNome!, codigo: f.codigo, gtin: f.gtin ?? "", preco: "", quantidadeInicial: "", ativo: true }));
    vs[1].preco = "120,00";
    const nova = { atributos: { [COR]: "Verde", [TAM]: "P" }, nome: "", codigo: "", gtin: "", preco: "", quantidadeInicial: "", ativo: true };
    await prod.salvarProduto(dados({ nome: "Vestido Midi", variacoes: [vs[0], vs[1], nova] }), null, pai.id);

    const depois = await prisma.produto.findMany({ where: { paiId: pai.id }, orderBy: { codigo: "asc" } });
    const porId = new Map(depois.map((f) => [f.id, f]));
    expect(porId.get(filhos[0].id)!.nome).toBe("Vestido Midi - Preto / P");
    expect(Number(porId.get(filhos[1].id)!.precoVenda)).toBe(120);
    expect(porId.get(filhos[1].id)!.precoProprio).toBe(true);
    // Azul / P e Azul / M saíram do formulário, mas têm movimento (estoque inicial, ajuste): ficam inativas
    expect(porId.get(filhos[2].id)!.ativo).toBe(false);
    expect(porId.get(filhos[3].id)!.ativo).toBe(false);
    expect(depois.find((f) => f.variacaoNome === "Verde / P")?.codigo).toBe("500-5");
  });

  it("não deixa repetir código de barras e não edita variação direto", async () => {
    const pai = await prod.salvarProduto(dados(), null);
    await expect(prod.salvarProduto(dados({ codigo: "600", nome: "Outro", variacoes: [{ ...linhas()[0] }] }), null)).rejects.toThrow(/código de barras/);
    const filho = await prisma.produto.findFirstOrThrow({ where: { paiId: pai.id } });
    await expect(prod.salvarProduto(dados({ possuiVariacoes: false, variacoes: [] }), null, filho.id)).rejects.toThrow(/variação/);
  });

  it("excluir o principal leva as variações (inativa as que têm movimento)", async () => {
    const pai = await prod.salvarProduto(dados({ variacoes: linhas().map((l) => ({ ...l, quantidadeInicial: "" })) }), null);
    const r = await prod.excluirProduto(pai.id);
    expect(r.mensagem).toMatch(/excluídos/);
    expect(await prisma.produto.count()).toBe(0);
  });
});
